package pact;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import java.util.*;
import java.util.regex.Pattern;
import static pact.Rules.*;

/** Validate weekday set operations against the previous weekly schedule. */
record WeekdayEdit(boolean handled, List<Integer> days) {
    private static final String WEEK="一二三四五六日";
    private static final String DAY="(工作日|周末|每天|周[一二三四五六日](?:[、,和及]?周?[一二三四五六日])*)";
    private static final Pattern EXCLUDE=Pattern.compile("^(?:除(?:了)?"+DAY+"(?:以)?外|(?:不要|去掉|排除|取消|跳过|不选|删掉|避开)"+DAY+"|"+DAY+"(?:休息|不要|不做|不练琴|不练|不安排|取消|跳过|除外|不打卡))$");
    private static final String CHANGE="(?:改为|改到|改成|换成|换到|调整为|调整到|移到|挪到|移至|改至|定在|设为)";
    private static final Pattern INCLUDE=Pattern.compile("^(仅保留|只保留|仅限|仅|只要|只选|"+CHANGE+"|只在|只)?"+DAY+"$");
    private static final Pattern ADD=Pattern.compile("^(?:(?:再|另外|额外)?(?:加上|新增|增加|添加|加|多加)"+DAY+"|"+DAY+"(?:也加上|也安排|也要|也练|也做))$");
    private static final Pattern MOVE=Pattern.compile("^(?:把|将)?(?:从)?"+DAY+CHANGE+DAY+"$");
    private static final Pattern UNCERTAIN=Pattern.compile("不|没|别|休息|除|跳过|取消|去掉|删|避开|或|还是|可能|也许|大概|暂时|待定|有空|看情况|改天|大约|应该|未定|再说|再看|吗|吧|呢|[?？]|这周|本周|上周|下周|隔周|下个周|明天|今天|后天|一次性|只做一次|仅一次");
    private static List<Integer> indices(String token){
        if(token.equals("工作日"))return List.of(0,1,2,3,4);
        if(token.equals("周末"))return List.of(5,6);
        if(token.equals("每天"))return List.of(0,1,2,3,4,5,6);
        return token.chars().map(WEEK::indexOf).filter(n->n>=0).distinct().sorted().boxed().toList();
    }
    // Only a single explicit weekly list provides evidence for interpreting
    // model numbering. A frequency, range or second list is not such evidence.
    // Leave an adjacent Chinese clock hour intact (周一五点, 周一三五七点).
    private static final Pattern LIST=Pattern.compile("每?周[一二三四五六日](?:[、,和及]?周?[一二三四五六日](?!点))*");
    private static final Pattern NEGATED=Pattern.compile("^(?:而)?不是(?:每)?"+DAY+"$");
    static List<Integer> rejected(String part){
        var m=NEGATED.matcher(part);
        return m.matches()?indices(m.group(1)):List.of();
    }
    private static String normalized(String input){
        return java.text.Normalizer.normalize(input,java.text.Normalizer.Form.NFKC)
            .replaceAll("\\s","").replaceAll("星期|礼拜","周").replace("周天","周日");
    }
    static String withoutWeekdays(String input){
        return LIST.matcher(normalized(input)).replaceAll(" ");
    }
    static List<Integer> stated(String input){
        String s=normalized(input);
        var m=LIST.matcher(s);
        if(!m.find()||s.substring(m.end()).matches("^(次|天|回|到|至|[-~—]).*"))return List.of();
        String rest=s.substring(0,m.start())+s.substring(m.end());
        if(rest.matches(".*(周|工作日|每天|不|除|休息|还是|或者|或|改|换|加|取消|跳过|隔|本次|今天|明天).*"))return List.of();
        return indices(m.group());
    }

    // Accept a different numbering convention only if the *entire* model
    // set agrees with the independently stated set. Never invent missing days.
    static boolean canonicalize(ObjectNode patch,List<Integer> expected){
        if(expected.isEmpty()||!patch.has("days"))return true;
        var days=patch.get("days");
        valid(days.isArray()&&!days.isEmpty()&&days.size()<=7);
        var proposed=new TreeSet<Integer>();
        for(var n:days)valid(n.isInt()&&n.intValue()>=0&&n.intValue()<=7&&proposed.add(n.intValue()));
        if(!List.copyOf(proposed).equals(expected)&&
           !proposed.stream().map(n->n-1).toList().equals(expected))return false;
        expected.forEach(patch.putArray("days")::add);
        return true;
    }

    static WeekdayEdit resolve(String input,JsonNode prior){
        String s=input.replaceAll("[\\s，。！!]","").replaceAll("星期|礼拜","周").replace("周天","周日")
            .replaceFirst("^(?:请|帮我)","").replaceFirst("(?:其他|其它|其余)不变$","").replaceAll("每周(?=[一二三四五六日])","周");
        var existing=new TreeSet<Integer>();
        prior.forEach(n->existing.add(n.intValue()));
        var move=MOVE.matcher(s);
        if(move.matches()){
            var from=indices(move.group(1));
            var to=indices(move.group(2));
            if(!existing.containsAll(from)){
                // A repeated explicit replacement can already be at its target.
                if(existing.equals(new TreeSet<>(to)))return new WeekdayEdit(true,to);
                return new WeekdayEdit(true,List.of());
            }
            existing.removeAll(from);
            existing.addAll(to);
            return new WeekdayEdit(true,List.copyOf(existing));
        }
        var add=ADD.matcher(s);
        if(add.matches()){
            if(existing.isEmpty())return new WeekdayEdit(true,List.of());
            existing.addAll(indices(add.group(1)!=null?add.group(1):add.group(2)));
            return new WeekdayEdit(true,List.copyOf(existing));
        }
        var exclude=EXCLUDE.matcher(s);
        if(exclude.matches()){
            String token=exclude.group(1)!=null?exclude.group(1):exclude.group(2)!=null?exclude.group(2):exclude.group(3);
            var remove=indices(token);
            var remaining=new ArrayList<Integer>();
            for(var n:prior)if(!remove.contains(n.intValue()))remaining.add(n.intValue());
            return new WeekdayEdit(true,remaining);
        }
        var include=INCLUDE.matcher(s);
        if(include.matches()){
            var set=indices(include.group(2));
            boolean unclear=prior.size()>0&&include.group(1)==null&&set.size()==1;
            return new WeekdayEdit(true,unclear?List.of():set);
        }
        String check=s.replaceAll("不设时长|不限时|不计时|不定时长","").replaceFirst("^(?:我想|我要|我)?(?:每?周一到周五|工作日)(.*)周末休息$","周一到周五$1");
        boolean mentions=check.matches(".*(周|工作日|每天|明天|今天|后天|一次性|只做一次|仅一次).*");
        if(mentions&&UNCERTAIN.matcher(check).find())return new WeekdayEdit(true,List.of());
        return new WeekdayEdit(false,List.of());
    }
    ObjectNode response(ObjectNode prior){
        var next=prior.deepCopy();
        if(!days.isEmpty())days.forEach(next.putArray("days")::add);
        String ask=days.isEmpty()?"days":"none";
        if(days.isEmpty())next.put("daysPending",true);
        else{
            next.remove("daysPending");
            for(String key:List.of("title","who","time","duration"))if(!next.has(key)){ask=key;break;}
            if(ask.equals("none")&&next.path("every").asInt()>0&&!next.has("until"))ask="until";
        }
        return obj().put("ask",ask).set("draft",next);
    }
}
