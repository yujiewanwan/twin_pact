from repo_paths import LEGACY
import base64
import datetime as dt
import json
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import skipUnless
from unittest.mock import patch

import clips
from model import slots, Problem
from test_pact import PairCase, PLAN


def fixture(ext,duration=1):
    with tempfile.TemporaryDirectory() as tmp:
        f=Path(tmp)/('test.'+ext)
        data='color=green:s=96x64' if ext=='mp4' else 'anullsrc=r=16000:cl=mono'
        subprocess.run([clips.FF,'-nostdin','-v','error','-f','lavfi','-i',data,
                        '-t',str(duration),'-metadata','title=PRIVATE_TEST',str(f)],check=True)
        return f.read_bytes()


class Reliability(PairCase):
    def test_writes(self):
        kwargs=dict(PLAN,requestId='a'*32,every=0)
        with ThreadPoolExecutor(5) as pool:
            replies=list(pool.map(lambda i:self.call('a','propose',**kwargs),range(5)))
        self.assertEqual(len(set(r['revision'] for r in replies)),1)
        self.assertEqual(len(self.call('b','status')['tasks']),1)
        self.call('a','propose',409,**dict(kwargs,title='改变了'))
        day=self.call('b','accept',id=1)['day']
        data=dict(id=1,day=day,at='09:00',requestId='b'*32,note='我做到了')
        first=self.call('b','done',**data)
        self.call('a','cheer',id=1,day=day,at='09:00')
        replay=self.call('b','done',**data)
        self.assertGreater(replay['revision'],first['revision'])
        self.assertTrue(replay['tasks'][0]['records'][day]['09:00']['cheer'])
        self.call('a','removeNote',403,id=1,day=day,at='09:00')
        self.call('b','removeNote',id=1,day=day,at='09:00')
        self.assertFalse(self.call('a','status')['tasks'][0]['records'][day]['09:00']['note'])

    def test_stale_tab(self):
        scope=self.call('a','status')['scope']
        self.call('b','propose',401,**PLAN,scope=scope)
        self.call('a','logout')
        self.call('a','create',name='另',zone='UTC')
        self.call('a','invite',401,kind='partner',scope=scope)
        self.call('a','calendar',401,scope=scope)

    def test_lunch_calendar(self):
        with patch('server.time') as clock:
            clock.time.return_value=dt.datetime.fromisoformat('2026-06-10T08:10+08:00').timestamp()
            self.call('a','propose',**dict(PLAN,time='11:00',until='14:00',lunch=True))
            self.assertEqual(self.call('b','calendar')['count'],0)
            t=self.call('b','accept',id=1)['tasks'][0]
            self.assertEqual(slots(t,'2026-06-10'),['11:00','13:00','14:00'])
            self.assertEqual(self.call('a','calendar')['count'],0)
            cal=self.call('b','calendar')
            self.assertEqual(cal['count'],21)
            self.assertEqual(cal['ics'].count('BEGIN:VALARM'),21)
            self.assertNotIn(t['title'],cal['ics'])
            self.assertIn('DTSTART:20260610T030000Z',cal['ics'])
            self.assertNotIn('DTSTART:20260610T040000Z',cal['ics'])
            self.call('b','done',400,id=1,at='12:00',day='2026-06-10')

    def test_rollback(self):
        self.call('a','propose',**dict(PLAN,every=0))
        day=self.call('b','accept',id=1)['day']
        args=dict(id=1,day=day,at='09:00',share=True,kind='audio',clip='YQ==')
        with patch('clips.ENABLED',False):
            self.call('b','done',503,**args)
            self.assertFalse(self.call('b','status')['clips'])
        self.call('b','done',400,**dict(args,share=False))
        self.call('b','done',400,**dict(args,image='x'))
        self.assertEqual(self.call('a','status')['tasks'][0]['records'],{})

    @skipUnless(clips.ENABLED,'FFmpeg unavailable')
    def test_clips(self):
        for i,ext in enumerate(['mp4','wav','m4a'],1):
            self.call('a','propose',**dict(PLAN,every=0))
            day=self.call('b','accept',id=i)['day']
            key=dict(id=i,day=day,at='09:00')
            raw=fixture(ext)
            args=dict(key,share=True,clip=base64.b64encode(raw).decode(),
                      kind='video' if ext=='mp4' else 'audio')
            self.call('a','done',403,**args)
            self.call('b','done',400,**dict(args,clip='not a clip'))
            self.call('b','done',**args)
            self.call('b','done',409,**args)
            self.call('visitor','photo',401,**key)
            saved=base64.b64decode(self.call('a','photo',**key)['clip'])
            self.assertNotIn(b'PRIVATE_TEST',saved)
            self.assertIn(b'mdat',saved)
            self.call('a','removePhoto',403,**key)
            self.call('b','removePhoto',**key)
            self.call('a','photo',404,**key)
            self.assertIn(day,self.call('a','status')['tasks'][i-1]['rewards'])
        with self.assertRaises(Problem):
            clips.transcode(base64.b64encode(fixture('wav',31)).decode(),'audio')
        with self.assertRaises(Problem):
            clips.transcode('A'*(clips.LIMIT*4//3+8),'video')

    def test_reminders(self):
        with patch('server.time') as c:
            c.time.return_value=dt.datetime.fromisoformat('2026-06-10T08:45+08:00').timestamp()
            self.call('a','propose',**PLAN)
            day=self.call('b','accept',id=1)['day']
            key=dict(id=1,day=day,at='09:00')
            self.call('a','nudge',409,**key)
            c.time.return_value+=900
            self.call('b','nudge',403,**key)
            self.call('a','nudge',**key)
            self.call('a','nudge',409,**key)
            self.call('a','snooze',403,**key)
            r=self.call('b','snooze',**key)
            self.assertEqual(r['tasks'][0]['snooze']['until'],r['stamp']+600)
            self.call('b','done',**key)
            self.call('b','snooze',409,**key)

    def test_rejected_untrusted_data(self):
        for data in [dict(PLAN,title=[]),dict(PLAN,days='123'),dict(PLAN,every=True),
                     dict(PLAN,time='12:00',until='12:50',lunch=True)]:
            self.call('a','propose',400,**data)
        self.call('a','propose',**dict(PLAN,state='active',author=1,records={'x':1},rewards={'x':[1]}))
        task=self.call('a','status')['tasks'][0]
        self.assertEqual([task[k] for k in ('state','author','records','rewards')],['pending',0,{},{}])
        self.call('a','propose',400,requestId='abc',**PLAN)

    def test_weekly_monday_makeup(self):
        with patch('server.time') as c:
            c.time.return_value=dt.datetime.fromisoformat('2026-06-13T09:15+08:00').timestamp()
            self.call('a','propose',400,**dict(PLAN,days=[1],weekly=2))
            self.call('a','propose',**dict(PLAN,every=0,weekly=2))
            self.call('b','accept',id=1)
            self.call('b','done',day='2026-06-13',id=1,at='09:00')
            self.call('b','reward',409,id=1,day='2026-06-08')
            c.time.return_value+=2*86400
            r=self.call('b','done',day='2026-06-14',id=1,at='09:00')
            self.assertEqual(r['tasks'][0]['rewards'],{'2026-06-08':[]})
            self.call('a','reward',id=1,day='2026-06-08')
            self.call('b','reward',id=1,day='2026-06-08')
            r=self.call('b','done',day='2026-06-15',id=1,at='09:00')
            self.assertEqual(r['tasks'][0]['rewards'],{'2026-06-08':[0,1]})
