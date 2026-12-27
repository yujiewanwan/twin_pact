"""Pair-local state transitions. Times are wall-clock minutes in the pair's zone."""
from datetime import date, timedelta
import re


class Problem(Exception):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)


def require(ok, message='请检查输入', status=400):
    if not ok:
        raise Problem(message, status)


def string(data, key, limit=48, default=None):
    value = data.get(key, default)
    require(isinstance(value, str) and len(value) <= limit)
    return value.strip()


def number(data, key, minimum, maximum):
    value = data.get(key)
    require(type(value) is int and minimum <= value <= maximum)
    return value


def minutes(value):
    require(re.fullmatch(r'([01]\d|2[0-3]):[0-5]\d', value), '时间无效')
    return int(value[:2])*60 + int(value[3:])


def slots(task, day):
    if day < task['start'] or (task.get('stop') and day >= task['stop']):
        return []
    if date.fromisoformat(day).weekday() not in task['days']:
        return []
    first = minutes(task['time'])
    if not task['every']:
        return [task['time']]
    cutoff = task.get('fromMinute',0) if day == task['start'] else 0
    return [f'{m//60:02}:{m%60:02}' for m in
            range(first, minutes(task['until'])+1, task['every']) if m >= cutoff
            and not (task.get('lunch') and 720<=m<780)]


def plan(data):
    days = data.get('days')
    require(isinstance(days, list) and 1 <= len(days) <= 7 and
            all(type(d) is int and 0 <= d <= 6 for d in days), '请选择星期')
    t = dict(title=string(data,'title'), who=number(data,'who',0,1),
             days=sorted(set(days)), time=string(data,'time',5),
             every=number(data,'every',0,240), reward=string(data,'reward',64,''),
             missed=string(data,'missed',64,'') or '一起商量，可以补做或调整')
    require(t['title'], '请写下要做的事')
    if t['reward'] and 'weekly' in data:
        t['weekly']=number(data,'weekly',0,len(t['days']))
    start = minutes(t['time'])
    if t['every']:
        t['lunch'] = data.get('lunch') is True
        t['until'] = string(data,'until',5)
        require(t['every'] >= 15 and start < minutes(t['until']), '请检查间隔和结束时间')
        require(any(not t['lunch'] or not 720<=m<780 for m in
                    range(start,minutes(t['until'])+1,t['every'])),'午休后没有活动时段')
    return t


def find(room, key):
    require(type(key) is int)
    task = next((t for t in room['tasks'] if t['id']==key), None)
    require(task, '找不到这份约定', 404)
    return task


def transition(room, me, data, now):
    action = data.get('op')
    today = now.date().isoformat()
    yesterday = (now.date()-timedelta(days=1)).isoformat()
    tomorrow = (now.date()+timedelta(days=1)).isoformat()
    if action == 'propose':
        t = plan(data)
        if data.get('base'):
            base = find(room, data['base'])
            require(base['state']=='active' and not base.get('stop'), '原约定已更新',409)
            t['base'] = base['id']
            require(base['who']==t['who'])
            if data.get('retire') is True:
                t = {**plan(base), 'base':base['id'], 'retire':True}
        room['seq'] += 1
        room['tasks'].append(dict(t, id=room['seq'], author=me, state='pending',
                                  records={}, rewards={}))
        return
    t = find(room, data.get('id'))
    if action in ('accept','decline'):
        require(t['state']=='pending', '已经处理过了',409)
        if action == 'decline':
            room['tasks'].remove(t)
            return
        require(t['author']!=me, '需要另一方确认',403)
        if t.get('base'):
            base = find(room, t['base'])
            require(not base.get('stop'), '原约定已更新',409)
            base['stop'] = tomorrow
            room['tasks'] = [p for p in room['tasks'] if p == t or
                             p.get('base')!=base['id'] or p['state']!='pending']
        t['state'] = 'active'
        t['start'] = tomorrow if t.get('base') else today
        if t['every'] and not t.get('base'):
            # Do not create retroactive obligations. Keep the current interval.
            t['fromMinute'] = now.hour*60+now.minute-t['every']+1
        if t.get('retire'):
            room['tasks'].remove(t)
        return
    require(t['state']=='active','尚未生效',409)
    day = string(data,'day',10)
    if action in ('ask','respond','withdraw','met'):
        require(day == today and slots(t,day), '邀请仅限今天的任务',409)
        own = t['who']==me
        moments = t.setdefault('moments',{})
        item = moments.get(day)
        if action == 'ask':
            require(own,'只能为自己邀请',403)
            require(not item,'每项每天一次',409)
            kind = string(data,'kind',12)
            require(kind in ('listen','quiz','walk','help','share'))
            moments[day] = dict(kind=kind,status='waiting',votes=[])
            return
        require(item and item['status'] in ('waiting','now','later'),'邀请已结束',409)
        if action == 'withdraw':
            require(own,'仅发起人可收回',403)
            item['status']='closed'
        elif action == 'respond':
            require(not own,'请伙伴回应',403)
            reply=string(data,'reply',12)
            require(reply in ('now','later','pass'))
            require(item['status']=='waiting' or reply=='pass','已回应',409)
            item['status']=reply
        else:
            require(item['status']!='waiting','请先回应',409)
            if me not in item['votes']:
                item['votes'].append(me)
            if len(item['votes'])==2:
                item['status']='met'
        return
    if action == 'reward':
        require(t['reward'] and day in t['rewards'], '当天尚未全部完成',409)
        votes = t['rewards'][day]
        if me not in votes:
            votes.append(me)
        return
    if action in ('verify','cheer','removeNote'):
        at = string(data,'at',5)
        record=t['records'].get(day,{}).get(at)
        require(record,'还没有打卡',409)
        if action=='removeNote':
            require(t['who']==me,'只能删除自己的文字',403)
            record['note']=''
        else:
            require(t['who']!=me,'需要伙伴操作',403)
            if action=='cheer' and 'cheer' not in record:
                phrase=string(data,'phrase',12,'')
                require(phrase in ('','effort','share','retry'))
                if phrase:
                    record['phrase']=phrase
            record[action]=True
        return
    require(day in (today,yesterday),'仅可补做昨天的任务',409)
    times = slots(t,day)
    at = string(data,'at',5)
    require(at in times,'日期或时间不在约定内')
    if action in ('nudge','snooze'):
        require(day==today and at<=now.strftime('%H:%M') and at not in t['records'].get(day,{}),
                '这个时段无需提醒',409)
        if action=='nudge':
            require(t['who']!=me,'只能提醒伙伴',403)
            require(t.get('nudge',{}).get('day')!=day,'今天已经提醒过了',409)
            t['nudge']=dict(day=day,at=at)
        else:
            require(t['who']==me,'只有本人能推迟提醒',403)
            t['snooze']=dict(day=day,at=at,until=int(now.timestamp())+600)
        return
    records = t['records'].setdefault(day,{})
    if action == 'done':
        require(t['who']==me,'只能自己打卡',403)
        require(day < today or not t['every'] or at <= now.strftime('%H:%M'),
                '这次活动还没到时间',409)
        require(at not in records or ('image' not in data and 'clip' not in data and not data.get('requestId')),'该时段已打卡，不会覆盖',409)
        if at not in records:
            records[at] = dict(note=string(data,'note',120,''), madeUp=day<today,
                               when=now.isoformat(timespec='minutes'))
        if t['reward'] and len(records)==len(times):
            if t.get('weekly'):
                # The week follows the scheduled day, even for a Monday makeup.
                when=date.fromisoformat(day)
                monday=when-timedelta(days=when.weekday())
                days=[(monday+timedelta(days=i)).isoformat() for i in range(7)]
                full=sum(bool(t['records'].get(d)) and len(t['records'][d])==len(slots(t,d))
                         for d in days)
                if full>=t['weekly']:
                    t['rewards'].setdefault(monday.isoformat(),[])
            else:
                t['rewards'].setdefault(day,[])
    else:
        raise Problem('未知操作')
