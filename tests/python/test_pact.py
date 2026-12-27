from repo_paths import LEGACY, TESTS
import datetime as dt
import json
from concurrent.futures import ThreadPoolExecutor
import http.client
import tempfile
import threading
import unittest
import photos
from zoneinfo import ZoneInfo
from unittest.mock import patch

from model import slots, plan, Problem
from server import make_server
from fake_model import fixture, SUGGESTION

PLAN = dict(title='散步',who=1,days=list(range(7)),time='09:00',every=60,
            until='10:00',reward='一起看电影')


class Rules(unittest.TestCase):
    def test_schedule(self):
        t = dict(plan(dict(PLAN,days=[0,1,2,3,4])),start='2026-01-01')
        self.assertEqual(slots(t,'2026-01-02'),['09:00','10:00'])
        self.assertEqual(slots(t,'2026-01-03'),[])
        self.assertEqual(slots(t,'2025-12-31'),[])

    def test_invalid(self):
        for change in [dict(time='25:00'),dict(days=[]),dict(who=True),dict(days=[7]),
                       dict(every=-1),dict(every=1),dict(until='08:00'),dict(title=' ')]:
            with self.subTest(change=change),self.assertRaises(Problem):
                plan(dict(PLAN,**change))


class PairCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.server=make_server(cls.tmp.name+'/test.sqlite',port=0)
        threading.Thread(target=cls.server.serve_forever,daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.tmp.cleanup()

    def call(self,person,op,expected=200,origin=None,**data):
        host,port=self.server.server_address
        c=http.client.HTTPConnection(host,port)
        c.request('POST','/api',json.dumps(dict(data,op=op)),{
            'Origin':origin or f'http://{host}:{port}','Content-Type':'application/json',
            'Cookie':self.cookies.get(person,'')})
        r=c.getresponse()
        result=json.loads(r.read())
        self.assertEqual(r.status,expected,result)
        if r.getheader('Set-Cookie'):
            self.cookies[person]=r.getheader('Set-Cookie').split(';')[0]
        c.close()
        return result

    def setUp(self):
        self.cookies={}
        self.call('a','create',name='蓝',zone='Asia/Shanghai')
        self.code=self.call('a','invite',kind='partner')['code']
        self.call('b','join',name='绿',code=self.code)

class Flow(PairCase):
    def test_without_pillow(self):
        # Run the actual server and API tests in an interpreter without site-packages.
        import sys
        import subprocess
        if not sys.flags.no_site:
            result=subprocess.run([sys.executable,'-S','-m','unittest',
                                   'test_pact.Flow.test_without_pillow'],
                                  cwd=TESTS,capture_output=True,text=True,timeout=15)
            self.assertEqual(result.returncode,0,result.stderr)
            return
        self.assertFalse(photos.ENABLED)
        r=self.call('a','status')
        self.assertFalse(r['images'])
        self.call('a','propose',**dict(PLAN,every=0))
        self.call('b','accept',id=1)
        args=dict(day=r['day'],id=1,at='09:00')
        self.call('b','done',503,image='YQ==',share=True,**args)
        self.assertFalse(self.call('b','status')['tasks'][0]['records'])
        self.call('b','done',note='蓝色星星',**args)
        t=self.call('a','verify',**args)['tasks'][0]
        self.assertEqual(t['records'][r['day']]['09:00']['note'],'蓝色星星')

    def test_access(self):
        self.call('c','join',403,name='灰',code=self.code)
        self.call('c','propose',401,**PLAN)
        self.call('a','propose',403,origin='https://example.org',**PLAN)
        self.call('a','propose',**PLAN)
        self.call('a','accept',403,id=1)
        self.call('b','accept',id=1)
        self.call('b','accept',409,id=1)
        self.call('c','create',name='灰',zone='UTC')
        self.assertEqual(self.call('c','status')['tasks'],[])
        self.call('c','invite',kind='partner')
        self.call('c','accept',409,id=1)
        self.call('d','join',name='白',code=self.call('c','invite',kind='partner')['code'])
        self.call('d','accept',404,id=1)

    def test_device(self):
        code=self.call('a','invite',kind='device')['code']
        self.assertEqual(self.call('c','join',code=code)['me'],0)
        self.call('a','revoke')
        self.assertTrue(self.call('c','status')['guest'])
        self.assertEqual(self.call('b','status')['me'],1)

    def test_expiry(self):
        code=self.call('b','invite',kind='device')['code']
        with patch('server.time.time',return_value=dt.datetime.now().timestamp()+601):
            self.call('c','join',403,code=code)

    def test_concurrent_join(self):
        code=self.call('b','invite',kind='device')['code']
        def use(i):
            try:
                return self.call(str(i),'join',code=code)['me']
            except AssertionError as ex:
                self.assertIn('403 != 200',str(ex))
                return -1
        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(sorted(pool.map(use,range(4))),[-1,-1,-1,1])

    def test_first_day(self):
        stamp=dt.datetime.fromisoformat('2026-02-01T15:15+08:00').timestamp()
        with patch('server.time.time',return_value=stamp):
            self.call('a','propose',**dict(PLAN,until='16:00'))
            task=self.call('b','accept',id=1)['tasks'][0]
            self.assertEqual(slots(task,'2026-02-01'),['15:00','16:00'])
            self.assertEqual(len(slots(task,'2026-02-02')),8)
            self.call('b','done',400,id=1,day='2026-02-01',at='10:00')

    def test_midnight(self):
        with patch('server.time.time') as clock:
            clock.return_value=dt.datetime.fromisoformat('2026-01-01T01:30+00:00').timestamp()
            self.call('a','propose',**PLAN)
            self.call('b','accept',id=1)
            args=dict(day='2026-01-01',id=1)
            self.call('b','done',409,at='10:00',**args)
            self.call('a','done',403,at='09:00',**args)
            self.call('b','done',at='09:00',note='ok',**args)
            self.call('b','done',at='09:00',note='duplicate',**args)
            self.call('b','verify',403,at='09:00',**args)
            self.call('a','verify',at='09:00',**args)
            self.call('b','reward',409,**args)
            self.call('b','propose',base=1,**dict(PLAN,time='08:00'))
            self.call('a','accept',id=2)
            clock.return_value=dt.datetime.fromisoformat('2026-01-01T16:01+00:00').timestamp()
            r=self.call('b','done',at='10:00',**args)
            self.assertEqual(r['day'],'2026-01-02')
            self.assertEqual(r['tasks'][1]['start'],r['day'])
            records=r['tasks'][0]['records'][args['day']]
            self.assertEqual(records['09:00']['note'],'ok')
            self.assertTrue(records['10:00']['madeUp'])
            for p in 'aab':
                t=self.call(p,'reward',**args)['tasks'][0]
            self.assertEqual(t['rewards'][args['day']],[0,1])
            clock.return_value+=86400
            self.call('b','done',409,at='10:00',**args)
            self.assertEqual(self.call('a','status')['tasks'][0]['rewards'],t['rewards'])

    def test_dst_fold(self):
        with patch('server.time.time') as clock:
            for fold in [0,1]:
                stamp=dt.datetime(2026,11,1,1,40,tzinfo=ZoneInfo('America/New_York'),fold=fold)
                clock.return_value=stamp.timestamp()
                if not fold:
                    self.call('x','create',name='云',zone='America/New_York')
                    self.call('y','join',name='雨',code=self.call('x','invite',kind='partner')['code'])
                    self.call('x','propose',**dict(PLAN,time='01:30'))
                    self.call('y','accept',id=1)
                r=self.call('y','done',id=1,day='2026-11-01',at='01:30')
                self.assertEqual(len(r['tasks'][0]['records']['2026-11-01']),1)

    def test_model_draft(self):
        self.call('a','suggest',503,phrase='虚构')
        with fixture() as fake:
            self.server.model=fake.config
            self.server.model_timeout=.15
            self.addCleanup(setattr,self.server,'model',None)
            self.addCleanup(setattr,self.server,'model_timeout',5)
            opts=dict(consent=True,target=fake.config)
            self.call('a','suggest',400,phrase='虚构',target=fake.config)
            self.call('a','suggest',400,phrase='虚构',consent=True,target={})
            self.call('x','suggest',401,phrase='虚构',**opts)
            self.assertEqual(fake.calls,[])
            for raw in ['越权','错时','空','错日','乱','拒绝','慢']:
                self.call('a','suggest',504 if raw=='慢' else 502,phrase=raw,**opts)
            result=self.call('a','suggest',phrase='说故事',note='不转发',**opts)
            self.assertEqual(result,{'draft':SUGGESTION})
            path,headers,body=fake.calls[-1]
            self.assertEqual(path,'/v1/chat/completions')
            self.assertNotIn('Cookie',headers)
            self.assertEqual(body['messages'][1],dict(role='user',content='说故事'))
            self.assertNotIn('不转发',json.dumps(body,ensure_ascii=False))
            self.assertEqual(self.call('b','status')['tasks'],[])
            self.call('a','propose',who=0,**result['draft'])
            self.call('a','done',409,id=1)
            self.call('a','accept',403,id=1)
            self.assertEqual(self.call('b','accept',id=1)['tasks'][0]['state'],'active')
        self.call('a','suggest',502,phrase='服务离线',**opts)

    def test_decline_retire(self):
        self.call('a','propose',**PLAN)
        self.call('b','decline',id=1)
        self.assertEqual(self.call('a','status')['tasks'],[])
        self.call('b','propose',**PLAN)
        self.call('a','accept',id=2)
        self.call('a','propose',**PLAN,base=2,retire=True)
        self.call('b','propose',**PLAN,base=2)
        tasks=self.call('b','accept',id=3)['tasks']
        self.assertEqual(len(tasks),1)
        self.assertIn('stop',tasks[0])
        self.call('a','accept',404,id=4)

    @unittest.skipUnless(photos.ENABLED, "Pillow unavailable")
    def test_private_photos(self):
        import base64
        import io
        import sqlite3
        from PIL import Image, PngImagePlugin
        import photos
        args=dict(day=self.call('a','status')['day'],id=1,at='09:00')
        self.call('a','propose',**dict(PLAN,every=0))
        self.call('b','accept',id=1)
        self.call('c','create',name='外',zone='Asia/Shanghai')
        self.call('d','join',name='另',code=self.call('c','invite',kind='partner')['code'])
        self.call('d','propose',**dict(PLAN,every=0))
        self.call('c','accept',id=1)
        png=io.BytesIO()
        meta=PngImagePlugin.PngInfo()
        meta.add_text('Comment','FICTITIOUS')
        Image.new('RGB',(32,24),'orange').save(png,'PNG',pnginfo=meta)
        encoded=base64.b64encode(png.getvalue()).decode()
        self.call('b','done',400,image=encoded,**args)
        self.call('a','done',403,image=encoded,share=True,**args)
        for bad in ['@',base64.b64encode(b'<svg/>').decode(),encoded[:50]]:
            self.call('b','done',400,image=bad,share=True,**args)
        self.call('b','done',413,image='A'*(photos.LIMIT*4//3+4),share=True,**args)
        big=io.BytesIO()
        Image.new('L',(8193,1)).save(big,'PNG')
        self.call('b','done',413,image=base64.b64encode(big.getvalue()).decode(),share=True,**args)
        self.assertFalse(self.call('a','status')['tasks'][0]['records'])
        r=self.call('b','done',image=encoded,share=True,**args)
        self.assertNotIn(encoded,json.dumps(r))
        self.call('b','done',409,image=encoded,share=True,**args)
        self.call('x','photo',401,**args)
        self.call('c','photo',404,**args)
        self.call('d','removePhoto',404,**args)
        self.call('a','removePhoto',403,**args)
        result=self.call('a','photo',**args)
        raw=base64.b64decode(result['jpeg'])
        self.assertNotIn(b'FICTITIOUS',raw)
        image=Image.open(io.BytesIO(raw))
        self.assertEqual(image.size,(32,24))
        self.assertEqual(image.format,'JPEG')
        self.assertFalse(image.getexif())
        self.assertEqual(self.call('b','photo',**args),result)
        self.call('b','removePhoto',**args)
        self.call('a','photo',404,**args)
        self.assertTrue(self.call('a','status')['tasks'][0]['records'][args['day']])
        with sqlite3.connect(self.server.path) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM photos').fetchone()[0],0)

    @unittest.skipUnless(photos.ENABLED, "Pillow unavailable")
    def test_strip_exif(self):
        import base64
        import io
        from PIL import Image
        from photos import clean_image
        source=io.BytesIO()
        exif=Image.Exif()
        exif[270]='FICTIONAL-LOCATION'
        Image.new('RGB',(1600,800),'blue').save(source,'JPEG',exif=exif)
        output=clean_image(base64.b64encode(source.getvalue()).decode())
        self.assertNotIn(b'FICTIONAL-LOCATION',output)
        self.assertEqual(Image.open(io.BytesIO(output)).size,(1440,720))
