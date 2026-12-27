package pact;

import tools.jackson.databind.node.ObjectNode;
import java.util.*;
import java.util.regex.Pattern;
import static pact.Rules.*;

/** Compute expected values for checking the response against the prior draft.
 * No browser parser or standalone creation path.
 */
final class ScheduleEdit {
    private static final Pattern SHIFT=Pattern.compile("^(?:再)?(晚|早|推迟|提前|延后|往后|往前)(半小时|[0-9]{1,3}分钟|[0-9]{1,2}小时)$");
    private static final Pattern LENGTH=Pattern.compile("^(?:每次|时长)?(?:改为|改成)?([0-9一二三四五六七八九十两百半]+(?:分钟|小时|刻钟))$");
    private static final Pattern AT=Pattern.compile("^(?:改为|改到|改成)?([01]?[0-9]|2[0-3]):([0-5][0-9])$");

    private static final Pattern SPOKEN=Pattern.compile("^(?:改为|改到|改成)?(早上|上午|晚上|下午)([1-9]|1[01]|十[一]?|[一二两三四五六七八九])点(半)?$");
    private static String clockText(String part){
        var m=SPOKEN.matcher(part);
        if(!m.matches())return part;
        String h=m.group(2).replace("两","二");
        int hour=h.matches("[0-9]+")?Integer.parseInt(h):h.equals("十一")?11:"零一二三四五六七八九十".indexOf(h);
        if(m.group(1).matches("晚上|下午"))hour+=12;
        return hour+(m.group(3)==null?":00":":30");
    }

    // The weekday operand can be followed immediately by a clock or shift.
    // Only strip the *current* action, never discard negations or a new title.
    private static String clauses(String raw,ObjectNode prior){
        String s=java.text.Normalizer.normalize(raw,java.text.Normalizer.Form.NFKC)
            .replaceAll("\\s","").replaceFirst("[。!]+$","")
            .replaceAll("星期|礼拜","周").replace("周天","周日");
        String title=prior.path("title").asText().replaceAll("\\s","");
        if(!title.isBlank())s=s.replaceFirst("^(?:请|帮我)?(?:把|将)?"+Pattern.quote(title)+"(?=从|改|换|调整|挪|移|新增|增加|加上)","");
        return s.replaceAll("(分钟|小时|休息)(?=每次|每周|周|再?(?:早|晚|提前|推迟)(?:半|[0-9]))","$1,")
            .replaceAll("(周[一二三四五六日](?:[、和及]周?[一二三四五六日])*|工作日|周末|每天)(?=(?:早上|上午|下午|晚上)?(?:[0-9]{1,2}:|[一二三四五六七八九十两0-9]+点)|再?(?:早|晚|提前|推迟|延后)(?:半|[0-9])|每次)", "$1,")
            .replaceAll("([0-9]:[0-9]{2}|点半?)(?=每次|时长)","$1,");
    }

    static ObjectNode apply(String raw,ObjectNode prior){
        if(!prior.has("title")&&!prior.has("time")&&!prior.has("days"))return null;
        String normalized=clauses(raw,prior);
        var parts=normalized.split("[,;。]+(?![一二三四五六日](?:[,、]|$))");
        boolean multiple=parts.length>1;
        boolean keepTime=false,keepLength=false;
        List<Integer> rejected=List.of();
        String title=prior.path("title").asText("").replaceAll("\\s","");
        // Permit an actor to restate exactly the existing activity, in any
        // clause. Never swallow a changed activity, negation or extra words.
        var actor=Pattern.compile("^(?:由)?(我自己|我本人|本人|我|伙伴|对方)(?:来)?(?:"+Pattern.quote(title)+")?$");
        String actorSeen=null;
        var next=prior.deepCopy();
        boolean daySeen=false,lengthSeen=false,timeSeen=false,unknown=false,recognized=false;
        for(String part:parts){
            if(part.isEmpty()||part.matches("(其他|其余|其它)不变"))continue;
            var subject=actor.matcher(part);
            if(subject.matches()){
                String who=subject.group(1).matches("伙伴|对方")?"partner":"me";
                if(actorSeen!=null&&!actorSeen.equals(who))unknown=true;
                next.put("who",who);
                actorSeen=who;
                recognized=true;
                continue;
            }
            var negative=WeekdayEdit.rejected(part);
            if(!negative.isEmpty()){
                if(!rejected.isEmpty())unknown=true;
                rejected=negative;
                continue;
            }
            if(part.matches("(?:应该是|是)(?:每?周|工作日|每天).*"))
                part=part.replaceFirst("^(?:应该是|是)","改为");
            if(part.matches("(开始)?时间(保持)?(不变|照旧)")){keepTime=true;continue;}
            if(part.matches("时长(保持)?(不变|照旧)")){keepLength=true;continue;}
            if(part.matches(".*(?:还是|或者|也许|可能|待定|大概|或|[?？]).*")&&
               part.matches(".*(?:点|:|分钟|小时).*")&&!part.contains("周")&&!multiple)
                return obj().put("ask","clarify").put("ambiguous",true).set("draft",prior.deepCopy());
            var shift=SHIFT.matcher(part);
            var at=AT.matcher(clockText(part));
            var length=LENGTH.matcher(part);
            if(shift.matches()||at.matches()){
                int value=-1;
                if(at.matches())value=Integer.parseInt(at.group(1))*60+Integer.parseInt(at.group(2));
                else if(prior.has("time")){
                    String amount=shift.group(2);
                    int delta=amount.equals("半小时")?30:Integer.parseInt(amount.substring(0,amount.length()-2))*(amount.endsWith("小时")?60:1);
                    if(shift.group(1).matches("早|提前|往前"))delta=-delta;
                    value=minute(prior.get("time").asText())+delta;
                }
                if(timeSeen||value<0||value>=1440)next.remove("time");
                else next.put("time",String.format(Locale.ROOT,"%02d:%02d",value/60,value%60));
                timeSeen=recognized=true;
            }else if(length.matches()||part.matches("不设时长|不限时|不计时|取消时长")){
                String value=length.matches()?length.group(1):"";
                if(lengthSeen||value.length()>16)next.remove("duration");
                else next.put("duration",value);
                lengthSeen=recognized=true;
            }else if(part.matches(".*(周|星期|礼拜|工作日|每天|今天|明天|后天).*")){
                var edit=WeekdayEdit.resolve(part,prior.path("days"));
                if(!edit.handled()){
                    if(!multiple&&!prior.has("days"))return null;
                    unknown=recognized=true;
                    continue;
                }
                if(daySeen||edit.days().isEmpty()||part.matches(".*(本次|这次|一次|本周|这周|下周|本星期|下星期|这星期).*")){
                    if(prior.has("days"))next.set("days",prior.get("days"));
                    else next.remove("days");
                    next.put("daysPending",true);
                }else{
                    edit.days().forEach(next.putArray("days")::add);
                    next.remove("daysPending");
                }
                daySeen=recognized=true;
            }else if(multiple&&part.matches(".*(点|:|晚|早|推迟|提前|时区).*")){
                next.remove("time");
                timeSeen=true;
            }else if(multiple&&part.matches(".*(分钟|小时|时长).*")){
                next.remove("duration");
                lengthSeen=true;
            }else unknown=true;
        }
        if(!rejected.isEmpty()){
            // Negative examples only constrain an explicit positive replacement.
            if(!daySeen||!next.has("days"))unknown=true;
            for(var day:next.path("days"))if(rejected.contains(day.intValue()))unknown=true;
        }
        if(keepTime&&timeSeen||keepLength&&lengthSeen)unknown=true;
        if(!recognized||(!multiple&&unknown))return null;
        valid((next.path("title").asText()+next.path("duration").asText("")).length()<=48);
        if(next.path("every").asInt()>0&&next.has("until")&&next.has("time")&&
            minute(next.get("until").asText())<=minute(next.get("time").asText()))next.remove("until");
        String ask=next.has("daysPending")?"days":unknown?"clarify":"none";
        if(ask.equals("none")){
            for(String k:List.of("title","who","days","time","duration"))if(!next.has(k)){ask=k;break;}
            if(ask.equals("none")&&next.path("every").asInt()>0&&!next.has("until"))ask="until";
        }
        boolean ambiguous=unknown||next.has("daysPending")||timeSeen&&!next.has("time")||
            lengthSeen&&!next.has("duration")||prior.has("until")&&!next.has("until");
        return obj().put("ask",ask).put("ambiguous",ambiguous).set("draft",ambiguous?prior.deepCopy():next);
    }
}
