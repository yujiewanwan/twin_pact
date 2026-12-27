package pact;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

final class Rules {
    static class Failure extends RuntimeException {
        final int status;
        Failure(int status,String message){super(message); this.status=status;}
    }
    static void check(boolean ok,int status,String message){
        if(!ok) throw new Failure(status,message);
    }
    static void valid(boolean ok){check(ok,400,"请检查输入");}
    static ObjectNode obj(){return JsonNodeFactory.instance.objectNode();}
    static String text(JsonNode data,String name,int max){
        var value=data.path(name);
        valid(value.isTextual() && value.asText().codePointCount(0,value.asText().length())<=max);
        return value.asText().strip();
    }
    static int number(JsonNode data,String name,int max){
        var value=data.path(name);
        valid(value.isInt() && value.intValue()>=0 && value.intValue()<=max);
        return value.intValue();
    }
    static int minute(String time){
        valid(time.matches("([01][0-9]|2[0-3]):[0-5][0-9]"));
        return LocalTime.parse(time).toSecondOfDay()/60;
    }
    static ObjectNode plan(JsonNode d){
        String title=text(d,"title",48), time=text(d,"time",5);
        valid(!title.isBlank());
        int first=minute(time), every=number(d,"every",240);
        var t=obj().put("title",title).put("who",number(d,"who",1)).put("time",time).put("every",every);
        if(d.has("duration"))t.put("duration",text(d,"duration",16));
        var days=d.path("days");
        valid(days.isArray() && days.size()>0 && days.size()<=7);
        var selected=new TreeSet<Integer>();
        for(var day:days){
            valid(day.isInt() && day.intValue()>=0 && day.intValue()<7);
            selected.add(day.intValue());
        }
        selected.forEach(t.putArray("days")::add);
        String missed=d.has("missed")?text(d,"missed",64):"";
        if(missed.isEmpty())t.put("missedDefault",true);
        t.put("missed",missed.isEmpty()?"一起商量，可以补做或调整":missed);
        t.put("reward",d.has("reward")?text(d,"reward",64):"");
        if(!t.path("reward").asText().isEmpty() && d.has("weekly"))
            t.put("weekly",number(d,"weekly",selected.size()));
        if(every>0){
            String until=text(d,"until",5);
            valid(every>=15 && minute(until)>first);
            t.put("until",until).put("lunch",BooleanNode.TRUE.equals(d.get("lunch")));
            valid(!intervals(t,0).isEmpty());
        }
        return t;
    }
    static List<String> intervals(JsonNode t,int cutoff){
        var out=new ArrayList<String>();
        int end=minute(t.get("until").asText());
        for(int i=minute(t.get("time").asText());i<=end;i+=t.get("every").asInt()){
            if(i>=cutoff && !(t.path("lunch").asBoolean() && i>=720 && i<780))
                out.add(LocalTime.ofSecondOfDay(i*60L).toString());
        }
        return out;
    }
    static List<String> slots(JsonNode t,LocalDate day){
        String date=day.toString(),start=t.path("start").asText();
        if(!"active".equals(t.path("state").asText()) || date.compareTo(start)<0 ||
            (t.has("stop") && date.compareTo(t.get("stop").asText())>=0) ||
            !((ArrayNode)t.get("days")).valueStream().anyMatch(x->x.asInt()==day.getDayOfWeek().getValue()-1))
            return List.of();
        return t.get("every").asInt()==0?List.of(t.get("time").asText()):
            intervals(t,date.equals(start)?t.path("fromMinute").asInt():0);
    }
    static ObjectNode find(ObjectNode room,int id){
        for(var t:room.path("tasks")) if(t.get("id").asInt()==id)return (ObjectNode)t;
        throw new Failure(404,"找不到这份约定");
    }
    static void vote(ArrayNode votes,int me){
        if(!votes.valueStream().anyMatch(v->v.asInt()==me))votes.add(me);
    }
    static void invite(ObjectNode t,int me,ObjectNode d,String op,String day,boolean own){
        var moments=t.withObjectProperty("moments");
        if(op.equals("ask")){
            check(own,403,"只能为自己邀请");
            check(!moments.has(day),409,"每项每天一次");
            String kind=text(d,"kind",12);
            valid(Set.of("listen","quiz","walk","help","share").contains(kind));
            moments.putObject(day).put("kind",kind).put("status","waiting").putArray("votes");
            return;
        }
        String status=moments.path(day).path("status").asText();
        check(Set.of("waiting","now","later").contains(status),409,"邀请已结束");
        var item=(ObjectNode)moments.get(day);
        switch(op){
            case "withdraw" -> {
                check(own,403,"仅发起人可收回");
                item.put("status","closed");
            }
            case "respond" -> {
                check(!own,403,"请伙伴回应");
                String reply=text(d,"reply",12);
                valid(Set.of("now","later","pass").contains(reply));
                check(status.equals("waiting") || reply.equals("pass"),409,"已回应");
                item.put("status",reply);
            }
            default -> {
                check(!status.equals("waiting"),409,"请先回应");
                var votes=(ArrayNode)item.get("votes");
                vote(votes,me);
                if(votes.size()==2)item.put("status","met");
            }
        }
    }
    static void transition(ObjectNode room,int me,ObjectNode d,ZonedDateTime now){
        var tasks=(ArrayNode)room.get("tasks");
        String op=text(d,"op",24);
        var today=now.toLocalDate();
        if(op.equals("propose")){
            var t=plan(d);
            int base=d.has("base")?number(d,"base",Integer.MAX_VALUE):0;
            if(base!=0){
                var old=find(room,base);
                check(old.path("state").asText().equals("active")&&!old.has("stop"),409,"原约定已更新");
                valid(old.get("who").equals(t.get("who")));
                if(BooleanNode.TRUE.equals(d.get("retire")))t=plan(old).put("retire",true);
                t.put("base",base);
            }
            int seq=room.get("seq").asInt()+1;
            room.put("seq",seq);
            t.put("id",seq).put("author",me).put("state","pending");
            t.putObject("records");
            t.putObject("rewards");
            tasks.add(t);
            return;
        }
        var t=find(room,number(d,"id",Integer.MAX_VALUE));
        boolean own=t.get("who").asInt()==me;
        boolean pending=t.path("state").asText().equals("pending");
        if(op.equals("decline")||op.equals("accept")){
            check(pending,409,"已处理");
            if(op.equals("decline")){tasks.removeIf(x->x==t);return;}
            check(t.get("author").asInt()!=me,403,"需要另一方确认");
            var start=today;
            if(t.has("base")){
                var old=find(room,t.get("base").asInt());
                check(!old.has("stop"),409,"原约定已更新");
                start=today.plusDays(1);
                old.put("stop",start.toString());
                tasks.removeIf(x->x!=t && t.get("base").equals(x.get("base")) && x.path("state").asText().equals("pending"));
            }else if(t.get("every").asInt()>0){
                t.put("fromMinute",now.toLocalTime().toSecondOfDay()/60-t.get("every").asInt()+1);
            }
            t.put("state","active").put("start",start.toString());
            if(t.path("retire").asBoolean())tasks.removeIf(x->x==t);
            return;
        }
        check(!pending,409,"尚未生效");
        String day=text(d,"day",10);
        var date=LocalDate.parse(day);
        valid(day.equals(date.toString()));
        var times=slots(t,date);
        if(Set.of("ask","respond","withdraw","met").contains(op)){
            check(date.equals(today)&&!times.isEmpty(),409,"邀请仅限今天的任务");
            invite(t,me,d,op,day,own);
            return;
        }
        var rewards=(ObjectNode)t.get("rewards");
        if(op.equals("reward")){
            check(rewards.has(day),409,"尚未达成奖励条件");
            vote((ArrayNode)rewards.get(day),me);
            return;
        }
        String at=text(d,"at",5);
        var records=(ObjectNode)t.get("records");
        var rec=records.path(day).path(at);
        if(Set.of("verify","cheer","removeNote").contains(op)){
            check(rec.isObject(),409,"还没有打卡");
            var r=(ObjectNode)rec;
            if(op.equals("removeNote")){
                check(own,403,"只能删除自己的文字");
                r.put("note","");
            }else{
                check(!own,403,"需要伙伴操作");
                if(op.equals("cheer")&&!r.has("cheer")&&d.has("phrase")){
                    String p=text(d,"phrase",12);
                    valid(Set.of("","effort","share","retry").contains(p));
                    if(!p.isEmpty())r.put("phrase",p);
                }
                r.put(op,true);
            }
            return;
        }
        check(date.equals(today)||date.equals(today.minusDays(1)),409,"仅可补做昨日任务");
        valid(times.contains(at));
        boolean due=minute(at)<=now.toLocalTime().toSecondOfDay()/60;
        if(op.equals("nudge")||op.equals("snooze")){
            check(date.equals(today)&&due&&rec.isMissingNode(),409,"无需提醒");
            if(op.equals("nudge")){
                check(!own,403,"只能提醒伙伴");
                check(!day.equals(t.path("nudge").path("day").asText()),409,"今天已提醒");
                t.putObject("nudge").put("day",day).put("at",at);
            }else{
                check(own,403,"只有本人能推迟");
                t.putObject("snooze").put("day",day).put("at",at).put("until",now.toEpochSecond()+600);
            }
            return;
        }
        valid(op.equals("done"));
        check(own,403,"只能自己打卡");
        check(date.isBefore(today)||t.get("every").asInt()==0||due,409,"还没到时间");
        if(!rec.isMissingNode()){
            check(!d.has("image")&&!d.has("clip")&&!d.has("requestId"),409,"该时段已打卡");
            return;
        }
        var entries=records.withObjectProperty(day);
        entries.putObject(at).put("note",d.has("note")?text(d,"note",120):"")
            .put("madeUp",date.isBefore(today)).put("when",now.withSecond(0).withNano(0).toOffsetDateTime().toString());
        if(!t.path("reward").asText().isEmpty() && entries.size()==times.size()){
            int weekly=t.path("weekly").asInt();
            var monday=date.minusDays(date.getDayOfWeek().getValue()-1);
            if(weekly==0)rewards.withArrayProperty(day);
            else if(monday.datesUntil(monday.plusWeeks(1)).filter(x->records.has(x.toString()) &&
                records.get(x.toString()).size()==slots(t,x).size()).count()>=weekly)
                rewards.withArrayProperty(monday.toString());
        }
    }
}
