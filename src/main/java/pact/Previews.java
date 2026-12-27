package pact;

import java.util.*;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static pact.Rules.*;

/** Bounded, device-scoped transient snapshots. No audio, chat messages or model credentials. */
final class Previews {
    private record Entry(String scope,int base,ObjectNode draft,ObjectNode terms,ObjectNode proposal,
                         String shift,long expires,String replayKey,String ask,boolean held){}
    private final Map<String,Entry> entries=new LinkedHashMap<>();
    private static final Pattern SHIFT=Pattern.compile("(晚|早|延后|推迟|提前|往前|往后)(半小时|[0-9]{1,3}分钟|[0-9]{1,2}小时)");
    static ObjectNode seed(JsonNode task,int me){
        var d=obj().put("who",task.get("who").intValue()==me?"me":"partner");
        for(String key:List.of("time","days","until","every","lunch"))if(task.has(key))d.set(key,task.get(key));
        String title=task.get("title").asText();
        String duration=DurationEvidence.explicit(title);
        if(duration!=null&&!duration.isBlank()&&title.endsWith(duration)&&title.length()>duration.length()){
            d.put("title",title.substring(0,title.length()-duration.length())).put("duration",duration);
        }else d.put("title",title);
        if(task.has("duration"))d.set("duration",task.get("duration"));
        return d;
    }
    private synchronized Entry get(String id,String scope){
        Entry e=entries.get(id);
        check(e!=null&&e.scope.equals(scope)&&e.expires>System.currentTimeMillis(),409,"预览已失效，请重新打开对话");
        return e;
    }
    // When the server completed a modification but its response was lost,
    // only the exact same scoped request may recover the still-current preview.
    private synchronized ObjectNode replay(String key,String scope){
        for(var row:entries.entrySet()){
            var e=row.getValue();
            if(!e.scope.equals(scope)||!key.equals(e.replayKey)||e.expires<=System.currentTimeMillis())continue;
            var result=obj().put("preview",row.getKey()).put("ask",e.ask);
            if(e.held)result.put("held",true);
            result.set("draft",e.draft);
            result.set("terms",e.terms);
            return result;
        }
        return null;
    }
    private synchronized void put(String id,Entry entry,String previous){
        entries.values().removeIf(e->e.expires<=System.currentTimeMillis());
        if(!previous.isEmpty()){
            get(previous,entry.scope);
            entries.remove(previous);
        }
        if(entries.size()>=512)entries.remove(entries.keySet().iterator().next());
        entries.put(id,entry);
    }
    private static void actor(String raw,ObjectNode context,ObjectNode d){
        int me=context.get("me").intValue();
        String line=raw.replaceFirst("^(我想让|请让|请提醒|提醒|让|给)","");
        int found=-1;
        for(int i=0;i<2;i++){
            String name=context.get("names").get(i).asText();
            if(!line.startsWith(name))continue;
            if(found!=-1||name.matches("爸爸|妈妈|女儿|孩子|我|自己|对方|伙伴")||
              !line.substring(name.length()).matches("(|[，,：:\\s].*|(每|周|星期|礼拜|工作日|早上|晚上|下午|上午|来|要|想|练琴|读书|阅读|散步|学习|画画|运动|站立|[0-9]).*)")){
                d.remove("who");return;
            }
            found=i;
        }
        if(line.matches("^(爸爸|妈妈|女儿|孩子).*")){d.remove("who");return;}
        if(found!=-1){
            d.put("who",found==me?"me":"partner");
            String name=context.get("names").get(found).asText(),title=d.path("title").asText();
            if(title.startsWith(name)&&title.length()>name.length())d.put("title",title.substring(name.length()).strip());
        }
    }
    ObjectNode turn(ObjectNode data,ObjectNode context,Drafts ai){
        String scope=text(data,"scope",24),prev=text(data,"previous",32),raw=text(data,"input",120);
        int base=number(data,"base",Integer.MAX_VALUE),me=context.get("me").intValue();
        JsonNode original=context.path("original");
        String key=prev.isEmpty()?null:Store.digest(data.toString());
        if(key!=null){
            var cached=replay(key,scope);
            if(cached!=null)return cached;
        }
        Entry prior=prev.isEmpty()?null:get(prev,scope);
        if(prior!=null)valid(prior.base==base);
        var expected=prior!=null?prior.draft:base==0?obj():seed(original,me);
        check(expected.equals(data.get("draft")),409,"草稿发生变化，请重新打开");
        var terms=prior!=null?prior.terms.deepCopy():obj().put("reward",original.path("reward").asText(""))
            .put("weekly",original.path("weekly").asInt()).put("missed",original.path("missedDefault").asBoolean()?"":original.path("missed").asText(""));
        var priorTerms=terms.deepCopy();
        var result=ai.chat(data);
        if(result.has("terms"))terms.setAll((ObjectNode)result.get("terms"));
        if(terms.path("reward").asText().isBlank())terms.put("weekly",0);
        var d=(ObjectNode)result.get("draft");
        String ask=result.get("ask").asText();
        actor(raw,context,d);
        if(d.has("title")&&!d.get("title").equals(expected.get("title"))&&!raw.contains(d.get("title").asText())){
            d.remove("title");ask="title";
        }
        if(base!=0&&!expected.get("who").equals(d.get("who"))){
            d.set("who",expected.get("who"));ask="fixed";
        }
        String shift=prior==null?"":prior.shift;
        var relative=SHIFT.matcher(raw);
        if(relative.find()&&expected.has("time")&&d.has("time")){
            String amount=relative.group(2);
            int delta=amount.equals("半小时")?30:Integer.parseInt(amount.substring(0,amount.length()-2))*(amount.endsWith("小时")?60:1);
            String offset=Integer.toString(relative.group(1).matches("早|提前|往前")?-delta:delta);
            if(offset.equals(shift)&&!raw.contains("再"+relative.group())){
                d.set("time",expected.get("time"));ask="repeat";
            }
            shift=offset;
        }else if(!Objects.equals(d.get("time"),expected.get("time")))shift="";
        boolean held=result.path("held").asBoolean();
        if(!held&&ask.equals("who")&&d.has("who"))ask="none";
        if(d.has("daysPending"))ask="days";
        if(ask.equals("none")){
            for(String field:List.of("title","who","days","time","duration"))
                if(!d.has(field)){ask=field;break;}
        }
        if(ask.equals("none")&&d.path("every").asInt()>0&&!d.has("until"))ask="until";
        if(ask.equals("none")&&terms.path("weekly").asInt()>d.path("days").size())ask="weekly";
        if(ask.equals("none")&&d.equals(expected)&&prior!=null&&prior.proposal!=null&&terms.equals(prior.terms)&&!raw.matches(".*(保持原样|不变|[0-9]时|[0-9][:：]|点).*"))ask="clarify";
        String id=UUID.randomUUID().toString().replace("-","");
        ObjectNode proposal=null;
        if(!held&&ask.equals("none")){
            var value=terms.deepCopy().put("base",base).put("title",d.get("title").asText()+d.get("duration").asText())
                .put("who",d.get("who").asText().equals("me")?me:1-me).put("every",d.path("every").asInt());
            for(String k:List.of("days","time","until","lunch","duration"))if(d.has(k))value.set(k,d.get(k));
            try{
                plan(value);
                proposal=value.put("op","propose").put("scope",scope).put("requestId",id);
            }catch(Failure invalid){ask="clarify";}
        }
        // The validated schedule, identity, reward terms and shift guard form one edit.
        // Never let a partial proposal become the next turn's starting point.
        boolean complete=expected.has("days")&&expected.has("title")&&expected.has("time")&&
            expected.has("who")&&expected.has("duration")&&!expected.has("daysPending")&&
            (expected.path("every").asInt()==0||expected.has("until"));
        if(proposal==null&&!expected.isEmpty()&&(complete||result.path("held").asBoolean()||
           Set.of("repeat","clarify","fixed","weekly","zone","mismatch").contains(ask))){
            d=expected.deepCopy();
            terms=priorTerms;
            shift=prior==null?"":prior.shift;
            result.set("draft",d);
            result.put("held",true);
        }
        put(id,new Entry(scope,base,d,terms,proposal,shift,System.currentTimeMillis()+1800000,
            key,ask,result.path("held").asBoolean()),prev);
        result.put("ask",ask).put("preview",id);
        result.set("terms",terms);
        return result;
    }
    ObjectNode proposal(ObjectNode data){
        valid(data.size()==4&&data.path("confirm").isBoolean()&&data.path("confirm").asBoolean());
        var e=get(text(data,"preview",32),text(data,"scope",24));
        check(e.proposal!=null,409,"请先回答未确定的问题");
        return e.proposal.deepCopy();
    }
}
