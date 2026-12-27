"""Start the real CLI twice without third-party packages. Only synthetic data."""
from repo_paths import LEGACY
import http.client
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest


class Restart(unittest.TestCase):
    def test_restart_text_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            with socket.socket() as s:
                s.bind(('127.0.0.1',0))
                port=s.getsockname()[1]
            cookies={}
            def post(actor,op,**kwargs):
                connection=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
                connection.request('POST','/api',json.dumps(dict(op=op,**kwargs)),{
                    'Origin':f'http://127.0.0.1:{port}','Content-Type':'application/json',
                    'Cookie':cookies.get(actor,'')})
                response=connection.getresponse()
                body=json.loads(response.read())
                self.assertEqual(response.status,200,body)
                if response.getheader('Set-Cookie'):
                    cookies[actor]=response.getheader('Set-Cookie').split(';')[0]
                connection.close()
                return body
            for run in range(2):
                cmd=[sys.executable,'-S',str(LEGACY / 'server.py'),
                     '--port',str(port)]
                with subprocess.Popen(cmd,cwd=tmp) as process:
                    try:
                        for _ in range(100):
                            self.assertIsNone(process.poll())
                            try:
                                post('visitor','status')
                                break
                            except ConnectionRefusedError:
                                time.sleep(.03)
                        else:
                            self.fail('server failed to start')
                        if not run:
                            post('a','create',name='星',zone='UTC')
                            code=post('a','invite',kind='partner')['code']
                            r=post('b','join',name='云',code=code)
                            self.assertFalse(r['images'])
                            post('a','propose',title='读书',who=1,every=0,
                                 time='07:00',days=list(range(7)))
                            day=post('b','accept',id=1)['day']
                            post('b','ask',id=1,day=day,kind='quiz')
                            post('b','done',id=1,day=day,at='07:00',note='读完了')
                        else:
                            r=post('a','status')
                            self.assertEqual(r['tasks'][0]['moments'][day]['kind'],'quiz')
                            self.assertEqual(r['tasks'][0]['records'][day]['07:00']['note'],'读完了')
                            self.assertEqual(post('b','status')['me'],1)
                    finally:
                        process.terminate()
