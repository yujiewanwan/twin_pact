package pact;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import static pact.Rules.*;

final class Reminders {
    static ObjectNode export(ObjectNode room,int me,ZonedDateTime now){
        var format=DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'",Locale.ROOT).withZone(ZoneOffset.UTC);
        var lines=new ArrayList<>(List.of("BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Twin Pact//Reminders//ZH"));
        int count=0;
        for(int i=0;i<7;i++){
            var day=now.toLocalDate().plusDays(i);
            for(var t:room.get("tasks")){
                if(t.get("who").asInt()!=me)continue;
                for(String at:slots(t,day)){
                    var event=day.atTime(LocalTime.parse(at)).atZone(now.getZone());
                    if(!event.isAfter(now)||t.path("records").path(day.toString()).has(at))continue;
                    String utc=format.format(event);
                    lines.addAll(List.of("BEGIN:VEVENT","UID:"+t.get("id")+"-"+utc+"@twinpact.local",
                        "DTSTAMP:"+format.format(now),"DTSTART:"+utc,"DURATION:PT1M","TRANSP:TRANSPARENT",
                        "SUMMARY:Twin Pact · 约定时间","BEGIN:VALARM","ACTION:DISPLAY","TRIGGER:PT0S",
                        "DESCRIPTION:打开 Twin Pact","END:VALARM","END:VEVENT"));
                    count++;
                }
            }
        }
        lines.add("END:VCALENDAR");
        return obj().put("ics",String.join("\r\n",lines)+"\r\n").put("count",count);
    }
}
