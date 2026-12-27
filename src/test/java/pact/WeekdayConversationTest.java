package pact;

import tools.jackson.databind.node.ObjectNode;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.*;

class WeekdayConversationTest {
    private ObjectNode turn(String input,ObjectNode draft,ObjectNode patch){
        var request=obj().put("zone","Asia/Shanghai").put("input",input);
        request.putArray("history");
        request.set("draft",draft);
        var output=obj().put("ask","none");
        output.set("patch",patch);
        return new Conversation(request).merge(output);
    }
    private ObjectNode wrong(){
        var d=obj().put("title","练琴").put("time","07:00").put("duration","20分钟");
        d.putArray("days").add(1).add(3).add(5);
        return d;
    }
    @Test void bothEncodingsOfEveryNonemptyWeeklySet(){
        for(int mask=1;mask<128;mask++)for(int offset=0;offset<=1;offset++){
            var names=new StringJoiner("、");
            var patch=obj().put("who","me").put("title","读书").put("time","19:00");
            var proposed=patch.putArray("days");
            var expected=obj().putArray("days");
            for(int day=0;day<7;day++)if((mask&(1<<day))!=0){
                names.add("一二三四五六日".substring(day,day+1));
                proposed.add(day+offset);
                expected.add(day);
            }
            var r=turn("我每周"+names+"晚上七点读书15分钟",obj(),patch);
            assertEquals("none",r.path("ask").asText(),names.toString());
            assertEquals(expected,r.path("draft").get("days"));
        }
    }
    @Test void bareHourAfterListIsNotMorning(){
        for(String clock:List.of("7点","七点","７点半","十一点","12点","五点")){
            var x=turn("每周一、三、五"+clock+"练琴，20分钟",obj(),wrong());
            assertEquals("time",x.path("ask").asText(),clock);
            assertFalse(x.path("draft").has("time"));
            assertEquals("[0,2,4]",x.path("draft").path("days").toString());
        }
        assertEquals(List.of(0),WeekdayEdit.stated("周一五点练琴"));
        assertTrue(Conversation.ambiguousTime("周一三五七点练琴"));
        for(String s:List.of("早上七点","晚上7点","19点","07:00","下午五点"))
            assertFalse(Conversation.ambiguousTime("周五"+s));
    }
    @Test void oldIncorrectDraftCanBeRepairedAtomically(){
        for(String input:List.of("我自己。是每周一、三、五晚上7点，不是周二、四、六。",
                "不是星期二、四、六，是每星期一、三、五晚上七点，我自己")){
            var patch=obj().put("time","19:00").put("who","me");
            patch.putArray("days").add(0).add(2).add(4);
            var result=turn(input,wrong(),patch);
            assertEquals("none",result.path("ask").asText());
            assertEquals(wrong().setAll(patch),result.get("draft"));
            for(var bad:List.of(patch.deepCopy().put("who","partner"),patch.deepCopy().put("time","07:00"),wrong())){
                var held=turn(input,wrong(),bad);
                assertTrue(held.path("held").asBoolean());
                assertEquals(wrong(),held.get("draft"));
            }
        }
    }
    @Test void conflictsAndUnrelatedModelSetsAreNotReinterpreted(){
        var bad=wrong();
        bad.putArray("days").add(0).add(3).add(6);
        var x=turn("每周一、三、五晚上七点练琴20分钟",obj(),bad);
        assertEquals("mismatch",x.path("ask").asText());
        assertTrue(x.path("draft").isEmpty());
        for(String raw:List.of("是周一、三晚上七点，不是周三","不是周三，晚上七点","周一还是周三，晚上七点")){
            var held=turn(raw,wrong(),bad);
            assertTrue(held.path("held").asBoolean());
            assertEquals(wrong(),held.get("draft"));
        }
        for(String raw:List.of("每周三次","周一到周五","周三或周五","周末休息","不是周三"))
            assertTrue(WeekdayEdit.stated(raw).isEmpty());
    }
    private static final String CORRECTION="是周一、三、五晚上7点，不是周二、四、六；我自己练琴";
    private ObjectNode pending(){
        var d=obj().put("title","练琴").put("duration","20分钟");
        d.putArray("days").add(0).add(2).add(4);
        return d;
    }
    @Test void correctionWithRepeatedCurrentActivity(){
        var changes=obj().put("time","19:00").put("who","me");
        var goal=pending().setAll(changes);
        for(var patch:List.of(changes,goal,goal.deepCopy().put("duration",20))){
            var r=turn(CORRECTION,pending(),patch);
            assertEquals("none",r.path("ask").asText());
            assertEquals(goal,r.get("draft"));
        }
        var partner=pending().put("title","阅读");
        var patch=obj().put("time","08:30").put("who","partner");
        var r=turn("由伙伴来阅读；是星期一、三、五早上八点半，不是星期二、四、六",partner,patch);
        assertEquals(partner.deepCopy().setAll(patch),r.get("draft"));
        assertEquals("none",r.path("ask").asText());
    }
    @Test void partialCanFillEmptySlotsButNeverSplitChanges(){
        for(String field:List.of("time","who")){
            var patch=obj().put(field,field.equals("time")?"19:00":"me");
            var r=turn(CORRECTION,pending(),patch);
            assertEquals(pending().setAll(patch),r.get("draft"));
            assertEquals(field.equals("time")?"who":"time",r.path("ask").asText());
            var old=wrong();
            old.remove("time");
            var blocked=turn(CORRECTION,old,patch);
            assertEquals(old,blocked.get("draft"));
            assertTrue(blocked.path("held").asBoolean());
        }
        assertThrows(Failure.class,()->turn(CORRECTION,pending(),obj()));
    }
    @Test void conflictsAndDifferentActivityAreNotStripped(){
        var full=obj().put("time","19:00").put("who","me");
        for(String raw:List.of(CORRECTION+"；伙伴练琴",CORRECTION.replace("我自己练琴","我自己不练琴"),
            CORRECTION.replace("练琴","画画"),CORRECTION.replace("晚上7点","7点"),
            CORRECTION.replace("二、四、六","三、四、六"),CORRECTION+"；晚上8点")){
            var r=turn(raw,pending(),full);
            assertEquals(pending(),r.get("draft"),raw);
            assertTrue(r.path("held").asBoolean(),raw);
        }
        for(var bad:List.of(full.deepCopy().put("who","partner"),full.deepCopy().put("title","画画"),
                full.deepCopy().put("duration","50分钟"),full.deepCopy().put("every",30))){
            var r=turn(CORRECTION,pending(),bad);
            assertEquals(pending(),r.get("draft"));
            assertEquals("mismatch",r.path("ask").asText());
        }
    }
}
