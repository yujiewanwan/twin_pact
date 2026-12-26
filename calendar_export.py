"""Seven day private snapshot with generic text, UTC and no personal identifiers."""
from datetime import datetime, timedelta, timezone
from model import slots


def calendar(room,me,now):
    def utc(t):
        return t.astimezone(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Twin Pact//Reminders//ZH']
    for offset in range(7):
        day=(now.date()+timedelta(days=offset)).isoformat()
        for task in room['tasks']:
            if task['state']!='active' or task['who']!=me:
                continue
            for at in slots(task,day):
                when=datetime.fromisoformat(day+'T'+at).replace(tzinfo=now.tzinfo)
                if utc(when)<=utc(now) or at in task['records'].get(day,{}):
                    continue
                lines+=['BEGIN:VEVENT',f'UID:{task["id"]}-{utc(when)}@twinpact.local',
                        'DTSTAMP:'+utc(now),'DTSTART:'+utc(when),'DURATION:PT1M',
                        'TRANSP:TRANSPARENT','SUMMARY:Twin Pact · 约定时间',
                        'BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:PT0S',
                        'DESCRIPTION:打开 Twin Pact','END:VALARM','END:VEVENT']
    return {'ics':'\r\n'.join(lines+['END:VCALENDAR','']), 'count':lines.count('BEGIN:VEVENT')}
