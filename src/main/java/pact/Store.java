package pact;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import org.springframework.stereotype.Component;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import java.security.*;
import java.time.*;
import java.sql.*;
import java.util.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import static pact.Rules.*;

@Component
final class Store {
    record Result(ObjectNode body,String token){}
    record Member(long room,int person){}
    private final SecureRandom random=new SecureRandom();
    private final String url;
    private final ObjectMapper json;
    private final Drafts drafts;
    Store(@Value("${pact.database}")String file,ObjectMapper json,Drafts drafts)throws Exception{
        this.json=json;this.drafts=drafts;
        url="jdbc:sqlite:"+file;
        try(var db=DriverManager.getConnection(url);var s=db.createStatement()){
            for(String sql:new ClassPathResource("schema.sql").getContentAsString(UTF_8).split(";"))
                if(!sql.isBlank())s.execute(sql);
        }
    }
    private String secret(int n){
        byte[] bytes=new byte[n];
        random.nextBytes(bytes);
        return HexFormat.of().withUpperCase().formatHex(bytes);
    }
    static String digest(String value){
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(UTF_8)));}
        catch(NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
    static int update(Connection db,String sql,Object... args)throws SQLException{
        try(var s=db.prepareStatement(sql)){
            for(int i=0;i<args.length;i++)s.setObject(i+1,args[i]);
            return s.executeUpdate();
        }
    }
    static long lastId(Connection db)throws SQLException{
        try(var s=db.createStatement();var r=s.executeQuery("SELECT last_insert_rowid()")){
            r.next();return r.getLong(1);
        }
    }
    static Member member(Connection db,boolean invite,String hash,long now)throws SQLException{
        String sql="SELECT room,person FROM "+(invite?"invites":"sessions")+" WHERE hash=? AND expires>?";
        try(var s=db.prepareStatement(sql)){
            s.setString(1,hash);s.setLong(2,now);
            try(var r=s.executeQuery()){return r.next()?new Member(r.getLong(1),r.getInt(2)):null;}
        }
    }
    ObjectNode load(Connection db,long id)throws Exception{
        try(var s=db.prepareStatement("SELECT body FROM rooms WHERE id=?")){
            s.setLong(1,id);
            try(var r=s.executeQuery()){
                check(r.next(),401,"请重新连接");
                return (ObjectNode)json.readTree(r.getString(1));
            }
        }
    }
    // SQLite serializes writers including the single-use invite and receipt checks.
    Result execute(String token,ObjectNode d,String op)throws Exception{
        try(var db=DriverManager.getConnection(url);var s=db.createStatement()){
            s.execute("PRAGMA secure_delete=ON");
            s.execute("PRAGMA busy_timeout=5000");
            boolean write=!Set.of("status","calendar","suggest","advise","chat","transcribe","photo").contains(op);
            byte[] payload=null;
            if(op.equals("done")&&(d.has("image")||d.has("clip"))){
                String hash=digest(token);
                var actor=member(db,false,hash,Instant.now().getEpochSecond());
                check(actor!=null&&(!d.has("scope")||hash.substring(0,24).equals(d.path("scope").asText())),401,"请重新连接");
                var copy=load(db,actor.room());
                var task=find(copy,number(d,"id",Integer.MAX_VALUE));
                check(task.get("who").asInt()==actor.person(),403,"只能自己打卡");
                if(!task.path("records").path(text(d,"day",10)).has(text(d,"at",5))){
                    transition(copy,actor.person(),d,ZonedDateTime.now(ZoneId.of(copy.path("zone").asText())));
                    payload=Media.clean(d);
                }
            }
            s.execute(write?"BEGIN IMMEDIATE":"BEGIN");
            try{
                Result result=apply(db,token,d,op,write,payload);
                s.execute("COMMIT");
                return result;
            }catch(Exception e){s.execute("ROLLBACK");throw e;}
        }
    }
    boolean replay(Connection db,long id,int me,ObjectNode d,long stamp)throws SQLException{
        if(!d.has("requestId"))return false;
        String ref=text(d,"requestId",32);
        valid(ref.matches("[0-9a-f]{32}"));
        var sorted=new TreeMap<String,JsonNode>();
        d.fields().forEachRemaining(e->sorted.put(e.getKey(),e.getValue()));
        String hash=digest(obj().setAll(sorted).toString());
        int inserted=update(db,"INSERT OR IGNORE INTO receipts VALUES(?,?,?,?,?)",id,me,ref,hash,stamp);
        if(inserted==1)return false;
        try(var s=db.prepareStatement("SELECT body FROM receipts WHERE room=? AND person=? AND ref=?")){
            s.setLong(1,id);s.setInt(2,me);s.setString(3,ref);
            try(var r=s.executeQuery()){check(r.next()&&hash.equals(r.getString(1)),409,"同一请求内容已变，请先同步");}
        }
        return true;
    }
    private Result apply(Connection db,String token,ObjectNode d,String op,boolean write,byte[] payload)throws Exception{
        long stamp=Instant.now().getEpochSecond();
        String hash=digest(token),newToken=null,code=null;
        Member user=member(db,false,hash,stamp);
        if(d.has("scope"))check(user!=null&&hash.substring(0,24).equals(d.get("scope").asText()),401,"设备身份已变更，请刷新");
        if(user==null&&op.equals("status"))return new Result(obj().put("guest",true),null);
        ObjectNode room;
        long id;
        int me;
        boolean connect=op.equals("create")||op.equals("join");
        if(connect){
            check(user==null,409,"请先退出当前设备");
            if(op.equals("create")){
                String name=text(d,"name",12),zone=text(d,"zone",64);
                valid(!name.isBlank()&&ZoneId.getAvailableZoneIds().contains(zone));
                room=obj().put("zone",zone).put("seq",0);
                room.putArray("names").add(name).addNull();
                room.putArray("tasks");
                update(db,"INSERT INTO rooms(body) VALUES(?)",room.toString());
                id=lastId(db);me=0;
            }else{
                String key=digest(text(d,"code",24).replace(" ","").toUpperCase(Locale.ROOT));
                var invitation=member(db,true,key,stamp);
                check(invitation!=null,403,"邀请码不正确、已使用或已过期");
                id=invitation.room();me=invitation.person();
                room=load(db,id);
                if(me==2){
                    var names=(ArrayNode)room.get("names");
                    check(names.get(1).isNull(),409,"已配对");
                    String name=text(d,"name",12);
                    valid(!name.isBlank()&&!name.equals(names.get(0).asText()));
                    names.set(1,TextNode.valueOf(name));me=1;
                }
                update(db,"DELETE FROM invites WHERE hash=?",key);
            }
            newToken=secret(32);
            hash=digest(newToken);
            update(db,"INSERT INTO sessions VALUES(?,?,?,?)",hash,id,me,stamp+7776000);
        }else{
            check(user!=null,401,"请重新连接");
            id=user.room();me=user.person();room=load(db,id);
        }
        var now=Instant.ofEpochSecond(stamp).atZone(ZoneId.of(room.get("zone").textValue()));
        boolean paired=!room.get("names").get(1).isNull();
        if(!connect)switch(op){
            case "status" -> {}
            case "logout" -> {
                update(db,"DELETE FROM sessions WHERE hash=?",hash);
                return new Result(obj().put("guest",true),"");
            }
            case "revoke" -> {
                update(db,"DELETE FROM sessions WHERE room=? AND person=? AND hash<>?",id,me,hash);
                update(db,"DELETE FROM invites WHERE room=? AND person=?",id,me);
            }
            case "invite" -> {
                String kind=text(d,"kind",8);
                valid(Set.of("partner","device").contains(kind));
                int target=kind.equals("device")?me:2;
                check(target!=2||!paired,409,"已有伙伴");
                code=secret(7);
                update(db,"DELETE FROM invites WHERE room=? AND person=?",id,target);
                update(db,"INSERT INTO invites VALUES(?,?,?,?)",digest(code),id,target,stamp+600);
            }
            case "calendar" -> {return new Result(Reminders.export(room,me,now),null);}
            case "transcribe" -> {
                check(paired,409,"请先配对");
                check(d.has("scope"),401,"请重新连接");
                return new Result(obj(),null);
            }
            case "chat" -> {
                check(paired,409,"请先配对");
                check(d.has("scope"),401,"请刷新后重试");
                check(room.get("zone").equals(d.get("zone")),409,"时区已变化，请重新打开");
                Conversation.authorizeShared(d,room,now.toLocalDate().toString());
                var context=obj().put("me",me);
                context.set("names",room.get("names"));
                int base=number(d,"base",Integer.MAX_VALUE);
                if(base!=0){
                    var original=find(room,base);
                    check(original.path("state").asText().equals("active")&&!original.has("stop"),409,"原约定已更新");
                    context.set("original",original);
                }
                return new Result(context,null);
            }
            case "suggest","advise" -> {check(paired,409,"请先配对");return new Result(obj(),null);}
            case "photo","removePhoto" -> {
                var result=Media.access(db,id,room,me,d,op.equals("removePhoto"));
                if(result!=null)return new Result(result,null);
            }
            default -> {
                check(paired,409,"请先配对");
                if((op.equals("propose")||op.equals("done"))&&replay(db,id,me,d,stamp))write=false;
                else{
                    transition(room,me,d,now);
                    if(op.equals("done")&&(d.has("image")||d.has("clip")))Media.attach(db,id,room,d,payload);
                }
            }
        }
        if(write){
            room.put("revision",room.path("revision").asLong()+1);
            update(db,"DELETE FROM receipts WHERE created<?",stamp-604800);
            update(db,"DELETE FROM invites WHERE expires<=?",stamp);
            update(db,"UPDATE rooms SET body=? WHERE id=?",room.toString(),id);
        }
        if(code!=null)room.put("code",code);
        room.put("stamp",stamp).put("scope",hash.substring(0,24)).put("me",me)
            .put("day",now.toLocalDate().toString()).put("clock",now.toLocalTime().withSecond(0).withNano(0).toString())
            .put("images",true).put("clips",Media.enabled());
        room.set("model",drafts.target);
        if(drafts.voice()!=null)room.set("audioTarget",drafts.voice().target);
        for(var task:room.withArray("tasks"))
            if(task.path("state").asText().equals("active")&&!task.has("stop"))
                ((ObjectNode)task).set("chatSeed",Previews.seed(task,me));
        room.put("canChat",drafts.target!=null);
        room.put("canAdvise",drafts.target!=null).put("missingModelKey",drafts.missingKey);
        return new Result(room,newToken);
    }
}
