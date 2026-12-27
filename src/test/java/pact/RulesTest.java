package pact;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.time.*;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.*;

class RulesTest {
    final ObjectNode room=obj().put("seq",0);
    final ZonedDateTime now=ZonedDateTime.parse("2026-06-10T08:00:00+08:00[Asia/Shanghai]");
    final ObjectNode plan=obj().put("op","propose").put("title","虚构任务").put("who",1)
        .put("time","11:00").put("until","14:00").put("every",60).put("lunch",true);
    RulesTest(){
        room.putArray("tasks");
        var days=plan.putArray("days");
        for(int i=0;i<7;i++)days.add(i);
    }
    ObjectNode accept(){
        transition(room,0,plan,now);
        transition(room,1,obj().put("op","accept").put("id",1),now);
        return find(room,1);
    }
    @Test void wallClock(){
        var task=accept();
        assertEquals(List.of("11:00","13:00","14:00"),slots(task,now.toLocalDate()));
        var cal=Reminders.export(room,1,now);
        assertEquals(21,cal.get("count").asInt());
        assertTrue(cal.get("ics").asText().contains("20260610T030000Z"));
        assertFalse(cal.get("ics").asText().contains("虚构任务"));
    }
    @Test void reminder(){
        var t=accept();
        var d=obj().put("op","nudge").put("day","2026-06-10").put("at","11:00").put("id",1);
        assertThrows(Failure.class,()->transition(room,0,d,now));
        transition(room,0,d,now.plusHours(3));
        assertThrows(Failure.class,()->transition(room,0,d,now.plusHours(3)));
        transition(room,1,d.put("op","snooze"),now.plusHours(3));
        assertEquals(now.plusHours(3).toEpochSecond()+600,t.path("snooze").path("until").asLong());
    }
    @Test void makeupSunday(){
        plan.put("weekly",1).put("every",0).put("reward","看星星");
        var t=accept();
        var d=obj().put("op","done").put("day","2026-06-14").put("at","11:00").put("id",1);
        transition(room,1,d,now.plusDays(5));
        assertTrue(t.path("rewards").has("2026-06-08"));
        assertFalse(t.path("rewards").has("2026-06-15"));
        d.put("op","reward").put("day","2026-06-08");
        for(int i:new int[]{1,1,0})transition(room,i,d,now.plusDays(5));
        assertEquals(2,t.path("rewards").path("2026-06-08").size());
    }
    @Test void dstRepeatedHour(){
        plan.put("time","01:30").put("every",0);
        accept();
        var when=ZonedDateTime.parse("2026-11-01T01:30-04:00[America/New_York]");
        var d=obj().put("op","done").put("day","2026-11-01").put("at","01:30").put("id",1).put("requestId","x");
        transition(room,1,d,when);
        assertThrows(Failure.class,()->transition(room,1,d,when.withLaterOffsetAtOverlap()));
    }
    @Test void expiry(){
        accept();
        var d=obj().put("id",1).put("day","2026-06-10").put("op","ask").put("kind","quiz");
        transition(room,1,d,now);
        d.put("op","respond").put("reply","now");
        assertThrows(Failure.class,()->transition(room,0,d,now.plusDays(1)));
    }
}
