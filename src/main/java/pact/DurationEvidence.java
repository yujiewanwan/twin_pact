package pact;

import java.util.regex.Pattern;
import com.fasterxml.jackson.databind.node.ObjectNode;
import static pact.Rules.*;

/** Only words supplied by the person may describe a duration. No inference from model text. */
final class DurationEvidence {
    private static final String LENGTH="(?:[0-9０-９一二两三四五六七八九十百零〇]+(?:[.．][0-9]+)?\\s*个?半?|半)\\s*(?:小时|钟头|分钟|刻钟|小時|分鍾|hours?|hrs?|mins?|minutes?|h|分(?!钟))";
    private static final Pattern DURATION=Pattern.compile(LENGTH,Pattern.CASE_INSENSITIVE);
    private static final Pattern NON_DURATION=Pattern.compile("(?:每隔?|间隔|提前|推迟|延后|延迟|晚|早|往后|往前|后移|前移|再过|之后)\\s*"+LENGTH+"|点[0-9一二三四五六七八九十零]+分(?!钟)");
    static String explicit(String raw){
        if(raw.matches(".*(不设时长|不定时长|不要时长|不限时|不计时|不限制时长|取消时长).*"))return "";
        var m=DURATION.matcher(NON_DURATION.matcher(raw).replaceAll(""));
        if(!m.find())return null;
        String length=m.group();
        if(m.find()||length.length()>16||raw.matches(".*(建议|多久|还是|或者|[?？]|大概|不要|不是|别用).*"))return null;
        return length;
    }
    static String action(String title){
        return DURATION.matcher(title).replaceAll("").replaceAll("[（(]\\s*[)）]|[，,·\\s]+$","").strip();
    }
    static void ground(ObjectNode patch,String input,ObjectNode current){
        String given=explicit(input);
        patch.remove("duration");
        if(patch.has("title")){
            String cleaned=action(patch.path("title").asText());
            if(cleaned.isBlank())patch.remove("title");
            else patch.put("title",cleaned);
        }
        if(given!=null)patch.put("duration",given);
        if(given==null&&patch.has("title")&&!patch.get("title").equals(current.get("title")))current.remove("duration");
    }
    static ObjectNode single(ObjectNode result,String phrase){
        var draft=(ObjectNode)result.get("draft");
        Conversation.constrainSchedule(draft,phrase,false);
        var dateEdit=WeekdayEdit.resolve(phrase,obj());
        if(dateEdit.handled()){
            draft.remove("days");
            if(!dateEdit.days().isEmpty())dateEdit.days().forEach(draft.putArray("days")::add);
        }
        if(Conversation.ambiguousTime(phrase)||phrase.matches(".*(时区|北京时间|纽约时间|美国时间|伦敦时间|UTC|GMT).*"))
            draft.remove("time");
        if(phrase.matches(".*(明天|后天|今天|下周|这周|仅一次|只做一次).*"))draft.remove("days");
        if(!draft.has("every"))draft.put("every",0);
        var missing=result.putArray("missing");
        for(String k:java.util.List.of("title","days","time","until")){
            if(!draft.hasNonNull(k)){
                if(!k.equals("until")||draft.path("every").asInt()>0)missing.add(k);
                draft.putNull(k);
            }
        }
        if(!draft.hasNonNull("title"))return result;
        String original=draft.path("title").asText(),clean=action(original),given=explicit(phrase);
        valid(!clean.isBlank());
        if(given==null)result.put("askDuration",true);
        String title=clean+(given==null?"":given);
        valid(title.length()<=48);
        draft.put("title",title);
        return result;
    }
}
