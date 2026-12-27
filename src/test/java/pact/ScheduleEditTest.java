package pact;

import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.*;

class ScheduleEditTest {
    ObjectNode base(){
        var prior=obj().put("title","练琴").put("time","19:00").put("who","me");
        prior.putArray("days").add(0).add(2).add(4);
        return prior;
    }

    @Test void replaysUseOriginalDraftAndNotTheModelTime(){
        var prior=base();
        var data=obj().put("input","每次20分钟，周三休息，晚半小时").put("zone","Asia/Shanghai");
        data.set("draft",prior);
        data.putArray("history");
        var turn=new Conversation(data);
        var output=obj().put("ask","days");
        output.putObject("patch").put("time","20:00").put("duration",60).put("who","partner").putArray("days").add(2);
        var disputed=turn.merge(output);
        assertEquals("days",disputed.path("ask").asText());
        assertEquals(prior,disputed.path("draft"));
        output.put("ask","none");
        output.putObject("patch").put("time","19:30").put("duration","20分钟").putArray("days").add(0).add(4);
        var first=turn.merge(output);
        assertEquals(first,turn.merge(output));
        assertEquals("none",first.path("ask").asText());
        var expected=base().put("duration","20分钟").put("time","19:30");
        expected.putArray("days").add(0).add(4);
        assertEquals(expected,first.path("draft"));
        assertEquals(base(),prior);
    }

    @Test void ambiguityPreservesEntirePrior(){
        for(String clause:new String[]{"这周三休息","周三休息一次","周三还是周五","不要周一、三、五"}){
            var result=ScheduleEdit.apply("每次20分钟，"+clause+"，晚半小时",base());
            assertEquals("days",result.path("ask").asText());
            assertEquals(base(),result.path("draft"));
        }
    }

    @Test void noMidnightWrappingOrGuessing(){
        var prior=base().put("time","23:50");
        var end=ScheduleEdit.apply("每次20分钟，周三休息，晚半小时",prior);
        assertEquals("time",end.path("ask").asText());
        assertEquals(prior,end.path("draft"));
        assertEquals("time",ScheduleEdit.apply("晚半小时，早半小时",prior).path("ask").asText());
    }

    @Test void ambiguousLengthBlocksWholeChange(){
        var end=ScheduleEdit.apply("每次20分钟还是30分钟，周三休息，晚半小时",base().put("duration","10分钟"));
        assertEquals("duration",end.path("ask").asText());
        assertEquals(base().put("duration","10分钟"),end.path("draft"));
    }

    @Test void allWeekdayMovesAndAdditions(){
        String week="一二三四五六日";
        for(int from=0;from<7;from++)for(int to=0;to<7;to++){
            var old=base().put("duration","15分钟").put("title","散步");
            old.putArray("days").add(from);
            var moved=ScheduleEdit.apply("把散步从每星期"+week.charAt(from)+"换到每周"+week.charAt(to)+"18:45，每次15分钟",old);
            var expected=old.deepCopy().put("time","18:45");
            expected.putArray("days").add(to);
            assertEquals(expected,moved.path("draft"));
            assertEquals("none",moved.path("ask").asText());
            var added=ScheduleEdit.apply("新增每周"+week.charAt(to)+"，提前15分钟",old);
            var days=expected.putArray("days").add(Math.min(from,to));
            if(from!=to)days.add(Math.max(from,to));
            assertEquals(expected,added.path("draft"));
        }
    }

    @Test void replacingOneDayKeepsUnmentionedDays(){
        var prior=base().put("duration","10分钟").put("every",60).put("until","22:00").put("lunch",true);
        var expected=prior.deepCopy().put("time","19:30");
        expected.putArray("days").add(1).add(2).add(4);
        assertEquals(expected,ScheduleEdit.apply("将周一挪到周二，延后30分钟",prior).path("draft"));
        assertEquals(prior,ScheduleEdit.apply("从周二改成周四，晚半小时",prior).path("draft"));
    }
}
