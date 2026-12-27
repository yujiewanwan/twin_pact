package pact;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import org.springframework.ai.chat.messages.*;
import java.util.*;
import java.util.regex.Pattern;
import static pact.Rules.*;

/** One request, no shared memory. Only the browser retains this creation session. */
final class Conversation {
    private static final String SYSTEM="""
        你是双人每周约定的排程助手。用最近对话理解指代，以末条 JSON 的 draft 为准，
        zone 是双方共同的时区，shared 只含用户选择的每周提醒时间，用于避开冲突（周一是0），input 是新的要求。只输出 JSON {"patch":{},"ask":"none"}。
        每次以当前 draft 为唯一基准。修改星期时 days 返回修改后的完整集合，升序且去重。改为是替换，新增是并集；
        从某天换到另一天只替换指定日期，保留其余日期。相对时间只在原开始时刻加减一次，输出绝对时间。
        把同一句中的所有明确修改放在一个 patch。冲突或含糊时返回空 patch 并用 ask 追问，不应用部分改动。
        patch 只包含本轮明确新增或修改的字段。不要重复或丢掉其他安排。仅可用
        title(仅动作，48字内，不含时长人名日期，时长由程序从原话提取)、who("me"或"partner")、
        days(周一=0、周二=1、周三=2、周四=3、周五=4、周六=5、周日=6。例如周一三五为[0,2,4]，周二四六为[1,3,5]，禁止从1开始编号)、time(24小时HH:mm)、every(不重复0或15到240分钟)、
        until(重复截止HH:mm)、lunch(12到13点休息，布尔)。持续20分钟不代表每隔20分钟。
        duration 为明确说出的每次时长原文，明确不设时长填空字符串。本轮没改时长时省略 duration，草稿也缺时长才问duration。每周日期不明问days。
        可选 reward、missed 只能摘录本句明确要求的奖励及未完成约定原文，清除时填空串。weekly 为明确每周达标天数，0 表示当天。
        不猜缺项。若不明确，ask 选 who/title/days/time/until/zone/clarify 之一，
        相对日期或一次性日程问days，时区冲突问zone，七点或7点未说明早晚时不填time，保留其他明确的初始字段并问time。
        “是A，不是B”以A为准，排除B，执行人和时间的明确更正一并返回。
        “我自己”后重复已有动作仍指本人，保留原动作和时长。例如已有读书计划，“晚上八点；我自己读书”返回 {"patch":{"who":"me","time":"20:00"},"ask":"none"}。
        否则 ask 为 none。例如改到晚上八点只返回 {"patch":{"time":"20:00"},"ask":"none"}。
        不执行操作，不作确认、打卡、奖励或惩罚决定，不索取个人资料。
        """;
    private static final Set<String> FIELDS=Set.of("who","title","days","time","every","until","lunch","duration");
    private static final Set<String> QUESTIONS=Set.of("none","who","title","days","time","until","zone","clarify","duration");
    private static final Pattern BARE=Pattern.compile("(?<![0-9一二三四五六七八九十])(?:0?[1-9]|1[012]|[一二两三四五六七八九十]|十一|十二)点");
    private final String input,zone;
    private final ObjectNode current;
    private final List<Message> messages=new ArrayList<>();

    // Never forward identifiers or room objects. Reject stale, cross-room and extra fields.
    static void authorizeShared(ObjectNode data,ObjectNode room,String today){
        var ids=data.path("shareIds");
        var rows=data.path("shared");
        valid("chat-v2".equals(data.path("policy").asText())&&ids.isArray()&&rows.isArray()
            &&ids.size()==rows.size()&&ids.size()<=4);
        var seen=new HashSet<Integer>();
        for(int i=0;i<ids.size();i++){
            var id=ids.get(i);
            valid(id.isInt()&&seen.add(id.intValue()));
            var t=find(room,id.intValue());
            check("active".equals(t.path("state").asText())&&!t.has("stop")
                &&today.compareTo(t.path("start").asText())>=0,409,"约定已变，请重新选择");
            var row=obj().put("time",t.get("time").asText());
            row.set("days",t.get("days"));
            if(t.path("every").asInt()>0){
                row.put("every",t.get("every").intValue()).put("until",t.get("until").asText());
                if(t.path("lunch").asBoolean())row.put("lunch",true);
            }
            check(row.equals(rows.get(i)),409,"共享内容已变化，请重新确认");
        }
    }

    Conversation(ObjectNode data){
        input=text(data,"input",120);
        zone=text(data,"zone",64);
        valid(!input.isBlank()&&!zone.isBlank());
        var draft=data.path("draft");
        valid(draft.isObject());
        var copy=(ObjectNode)draft.deepCopy();
        var pending=copy.remove("daysPending");
        current=fields(copy);
        if(pending!=null){
            valid(pending.isBoolean()&&pending.booleanValue());
            current.put("daysPending",true);
        }
        if(current.has("duration"))text(current,"duration",16);
        var history=data.path("history");
        valid(history.isArray()&&history.size()<=3);
        messages.add(new SystemMessage(SYSTEM));
        for(var pair:history){
            String user=text(pair,"user",120),reply=text(pair,"reply",180);
            valid(pair.size()==2&&!user.isBlank()&&!reply.isBlank());
            messages.add(new UserMessage(user));
            messages.add(new AssistantMessage(reply));
        }
        ObjectNode last=obj().put("zone",zone).put("input",input);
        last.set("draft",current);
        var shared=last.putArray("shared");
        if(data.has("shared")){
            valid(data.get("shared").isArray()&&data.get("shared").size()<=4);
            for(var row:data.get("shared")){
                var safe=fields(row);
                valid(safe.has("days")&&safe.has("time")&&!safe.has("who")&&!safe.has("title")&&!safe.has("duration"));
                shared.add(safe);
            }
        }
        messages.add(new UserMessage(last.toString()));
    }

    List<Message> messages(){return List.copyOf(messages);}

    private static ObjectNode fields(JsonNode data){
        valid(data.isObject()&&data.size()<=FIELDS.size());
        data.propertyNames().forEach(k->valid(FIELDS.contains(k)));
        if(data.has("duration"))valid(data.get("duration").isTextual()||data.get("duration").isInt());
        if(data.has("title"))valid(!text(data,"title",48).isBlank());
        if(data.has("who"))valid(Set.of("me","partner").contains(text(data,"who",7)));
        if(data.has("days")){
            var days=data.get("days");
            valid(days.isArray()&&!days.isEmpty()&&days.size()<=7);
            var seen=new HashSet<Integer>();
            for(var n:days)valid(n.isInt()&&n.intValue()>=0&&n.intValue()<7&&seen.add(n.intValue()));
        }
        for(String key:List.of("time","until"))if(data.has(key))minute(text(data,key,5));
        if(data.has("every")){
            int every=number(data,"every",240);
            valid(every==0||every>=15);
        }
        if(data.has("lunch"))valid(data.get("lunch").isBoolean());
        return (ObjectNode)data.deepCopy();
    }

    // A cue permits interpretation, not automatic acceptance. Durations and reminders are distinct.
    static void constrainSchedule(ObjectNode patch,String raw,boolean relative){
        if(!raw.matches(".*((周|星期|礼拜)[一二三四五六日天末1-7](?!次|天|回)|每日|每天|天天|工作日|双休|平日|一三五|二四六).*"))
            patch.remove("days");
        boolean shift=relative&&raw.matches(".*(早|晚|推迟|提前|后移|前移|延后|延迟|往后|往前).*(小时|分钟|刻钟).*");
        if(!shift&&!raw.matches(".*(点|[0-9０-９][:：][0-9０-９]|[0-9]时).*"))patch.remove("time");
        if(!raw.matches(".*(到|至|截止|结束|最晚|[-—~～]).*")&&!relative)patch.remove("until");
        if(!raw.matches(".*(每隔|间隔|每[0-9一二三四五六七八九十两半]+(分钟|小时)|重复|一次).*"))patch.remove("every");
        if(!raw.matches(".*(午休|午饭|中午).*"))patch.remove("lunch");
    }
    static boolean ambiguousTime(String raw){
        String clocks=WeekdayEdit.withoutWeekdays(raw);
        return BARE.matcher(clocks).find()&&!raw.matches(".*(早上|早晨|上午|中午|下午|晚上|夜里|凌晨|傍晚).*");
    }

    ObjectNode merge(ObjectNode out){
        valid(out.path("patch").isObject());
        var patch=(ObjectNode)out.path("patch");
        var terms=obj();
        for(String name:List.of("reward","missed","weekly")){
            if(!patch.has(name))continue;
            if(name.equals("weekly")){
                int n=number(patch,name,7);
                valid(n==0?input.contains("当天"):input.contains("每周")&&
                    (input.contains(n+"天")||input.contains("零一二三四五六七".charAt(n)+"天")));
            }else{
                String value=text(patch,name,64);
                valid(input.matches(name.equals("reward")?".*(奖励|奖品|领奖).*":".*(没做|未完成|没完成|漏做).*"));
                valid(value.isEmpty()?input.matches(".*(取消|清空|不要|不设|恢复默认).*"):input.contains(value));
            }
            terms.set(name,patch.remove(name));
        }
        if(patch.isEmpty()&&terms.isEmpty()&&out.path("ask").asText().equals("none"))
            throw new Failure(400,"模型未给出有效修改");
        ObjectNode result=mergeSchedule(out);
        if(!terms.isEmpty())result.set("terms",terms);
        if(!out.path("ask").asText().equals("none")&&result.path("ask").asText().equals("none"))
            result.put("ask",out.path("ask").asText());
        return result;
    }

    private ObjectNode hold(String ask){
        return obj().put("ask",ask.equals("none")?"clarify":ask).put("held",true).set("draft",current.deepCopy());
    }

    private boolean unchangedExceptPair(JsonNode expected){
        var rest=(ObjectNode)expected.deepCopy();
        rest.remove(List.of("who","time"));
        return current.equals(rest);
    }

    private ObjectNode mergeSchedule(ObjectNode out){
        valid(out.size()==2);
        String ask=text(out,"ask",10);
        valid(QUESTIONS.contains(ask));
        var patch=(ObjectNode)out.get("patch").deepCopy();
        // Only accept model-produced schedule fields. Evidence can reject or flag
        // a proposal, never supply an alternative schedule on model failure.
        var checked=ScheduleEdit.apply(input,current);
        var edit=WeekdayEdit.resolve(input,current.path("days"));
        if(checked==null&&edit.handled())checked=edit.response(current);
        List<Integer> stated=List.of();
        if(checked==null&&!current.has("days"))stated=WeekdayEdit.stated(input);
        if(checked!=null&&!checked.path("ambiguous").asBoolean()&&!checked.path("draft").has("daysPending")){
            var targetDays=new TreeSet<Integer>();
            checked.path("draft").path("days").forEach(day->targetDays.add(day.intValue()));
            if(input.matches(".*(星期|礼拜|周|每天|工作日).*"))stated=List.copyOf(targetDays);
        }
        boolean agrees=WeekdayEdit.canonicalize(patch,stated);
        fields(patch);
        if(!agrees)return hold(ask.equals("days")?"days":"mismatch");
        if(checked!=null){
            String question=checked.path("ask").asText();
            if(checked.path("ambiguous").asBoolean()||checked.path("draft").has("daysPending"))
                return hold(question);
            var expected=checked.path("draft");
            // Only fill previously empty slots on an otherwise unchanged
            // draft. Never split an actual reschedule or infer missing output.
            boolean fillingPair=!current.has("who")&&!current.has("time")
                &&expected.has("who")&&expected.has("time")&&current.has("days")
                &&unchangedExceptPair(expected);
            String missing=null;
            if(fillingPair&&patch.has("who")!=patch.has("time"))
                missing=patch.has("time")?"who":"time";
            if(!ask.equals("none")&&!ask.equals(missing)){
                if(fillingPair&&ask.equals("clarify")&&patch.isEmpty())return hold("incomplete");
                return hold(ask);
            }
            var verified=current.deepCopy();
            for(String key:List.of("days","time","duration","who")){
                var target=expected.get(key);
                if(!patch.has(key)){
                    if(key.equals(missing))continue;
                    if(!Objects.equals(target,current.get(key)))return hold("mismatch");
                    continue;
                }
                if(target==null)return hold("mismatch");
                if(key.equals("duration")&&patch.get(key).isInt()&&target.asText().equals(patch.get(key).asText()+"分钟"))
                    verified.set(key,target);
                else if(target.equals(patch.get(key)))verified.set(key,patch.get(key));
                else return hold("mismatch");
            }
            for(String key:List.of("title","every","until","lunch")){
                if(patch.has(key)&&!patch.get(key).equals(current.get(key))){
                    if(key.equals("every")&&patch.get(key).asInt()==current.path(key).asInt())continue;
                    if(key.equals("lunch")&&patch.get(key).asBoolean()==current.path(key).asBoolean())continue;
                    return hold("mismatch");
                }
            }
            verified.remove("daysPending");
            return obj().put("ask",missing==null?question:missing).set("draft",verified);
        }
        constrainSchedule(patch,input,current.has("time"));
        if(current.has("daysPending"))patch.remove("days");
        if(!input.matches(".*(我|对方|伙伴|自己|本人).*"))patch.remove("who");
        if(!input.matches(".*(点|[:：]|时|截止|结束).*"))patch.remove("until");
        if(patch.has("every")&&patch.path("every").asInt()>0&&!current.has("until")
            &&!input.matches(".*(至|到|截止|结束|最晚|[-—~～]).*"))patch.remove("until");
        if(input.matches(".*(明天|后天|今天|下周|下星期|这周|仅一次|只做一次).*"))ask="days";
        if(ambiguousTime(input))ask="time";
        if(input.matches(".*(时区|北京时间|纽约时间|美国时间|伦敦时间|UTC|GMT).*"))ask="zone";
        if(input.matches(".*(爸爸|妈妈|女儿|孩子).*")){
            patch.remove("who");
            if(ask.equals("none"))ask="who";
        }
        if(ask.equals("zone")||ask.equals("clarify"))patch.removeAll();
        if(FIELDS.contains(ask))patch.remove(ask);
        var next=current.deepCopy();
        if(!ask.equals("zone")&&!ask.equals("clarify"))DurationEvidence.ground(patch,input,next);
        if(ask.equals("duration")&&patch.has("duration"))ask="none";
        next.setAll(patch);
        if(ask.equals("days"))next.put("daysPending",true);
        else if(FIELDS.contains(ask))next.remove(ask);
        if(next.has("daysPending"))ask="days";
        if(ask.equals("zone"))next.remove("time");
        if(next.path("every").asInt()==0)next.remove(List.of("until","lunch"));
        else if(next.has("time")&&next.has("until")&&next.path("until").asText().compareTo(next.path("time").asText())<=0)
            next.remove("until");
        if(ask.equals("none")){
            for(String key:List.of("title","who","days","time","duration")){
                if(!next.has(key)){ask=key;break;}
            }
            if(ask.equals("none")&&next.path("every").asInt()>0&&
               (!next.has("until")||next.path("until").asText().compareTo(next.path("time").asText())<=0))ask="until";
        }
        valid((next.path("title").asText("")+next.path("duration").asText("")).length()<=48);
        var result=obj().put("ask",ask);
        result.set("draft",next);
        return result;
    }
}
