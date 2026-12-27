"""Synthetic HTTP contracts against the packaged JAR."""
import base64
import http.client
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import tempfile
import unittest

PLAN = dict(title='散步',who=1,days=list(range(7)),time='09:00',every=60,
            until='10:00',reward='一起看电影')


def fixture(ext,duration=1):
    with tempfile.TemporaryDirectory() as tmp:
        f=Path(tmp)/('test.'+ext)
        data='color=green:s=96x64' if ext=='mp4' else 'anullsrc=r=16000:cl=mono'
        subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i',data,
                        '-t',str(duration),'-metadata','title=PRIVATE_TEST',str(f)],check=True)
        return f.read_bytes()


class PairCase(unittest.TestCase):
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


class Contracts(PairCase):
    def test_device(self):
        code=self.call('a','invite',kind='device')['code']
        self.assertEqual(self.call('c','join',code=code)['me'],0)
        self.call('a','revoke')
        self.assertTrue(self.call('c','status')['guest'])
        self.assertEqual(self.call('b','status')['me'],1)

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

    def test_private_photos(self):
        import io
        import sqlite3
        from PIL import Image, PngImagePlugin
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
        self.call('b','done',413,image='A'*((3*1024*1024)*4//3+4),share=True,**args)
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

    def prepare(self):
        self.call('a','propose',**dict(PLAN,every=0))
        args=dict(id=1,day=self.call('a','status')['day'])
        self.call('b','ask',409,**args,kind='listen')
        self.call('b','accept',id=1)
        return args

    def test_roles_and_isolation(self):
        args=self.prepare()
        self.call('a','ask',403,**args,kind='listen')
        self.call('b','ask',400,**args,kind='message')
        self.call('b','ask',**args,kind='listen')
        self.call('b','ask',409,**args,kind='walk')
        self.call('a','withdraw',403,**args)
        self.call('b','respond',403,**args,reply='now')
        self.call('a','met',409,**args)
        self.call('a','respond',400,**args,reply='agree')
        self.call('a','respond',**args,reply='later')
        self.call('a','respond',409,**args,reply='now')
        self.call('c','create',name='云',zone='UTC')
        self.assertEqual(self.call('c','status')['tasks'],[])
        self.call('c','met',409,**args)
        for who in ('a','a','b'):
            t=self.call(who,'met',**args)['tasks'][0]
            self.assertEqual(t['moments'][args['day']]['status'],'later' if who=='a' else 'met')
            self.assertEqual((t['records'],t['rewards']),({},{}))
        self.call('b','withdraw',409,**args)

    def test_opt_out(self):
        args=self.prepare()
        self.call('b','ask',**args,kind='quiz')
        self.call('a','respond',**args,reply='pass')
        self.call('b','met',409,**args)
        args['at']='09:00'
        self.call('b','done',**args)
        self.call('b','cheer',403,**args,phrase='effort')
        self.call('a','cheer',400,**args,phrase='unsafe')
        self.call('a','cheer',**args,phrase='share')
        t=self.call('a','cheer',**args,phrase='retry')['tasks'][0]
        self.assertEqual(t['records'][args['day']]['09:00']['phrase'],'share')
        self.assertIn(args['day'],t['rewards'])

    def test_clips(self):
        if not self.call('a','status')['clips']:
            self.skipTest('Java media codecs unavailable')
        for i,ext in enumerate(['mp4','wav','m4a'],1):
            self.call('a','propose',**dict(PLAN,every=0))
            day=self.call('b','accept',id=i)['day']
            key=dict(id=i,day=day,at='09:00')
            if ext=='wav':
                long_clip=base64.b64encode(fixture('wav',31)).decode()
                self.call('b','done',400,share=True,kind='audio',clip=long_clip,**key)
                self.call('b','done',413,share=True,kind='audio',clip='A'*11184816,**key)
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
