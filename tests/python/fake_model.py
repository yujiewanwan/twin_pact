"""Synthetic local protocol fixture. Never used by the application."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from contextlib import contextmanager
import json
import time
import threading

SUGGESTION=dict(title='读星星故事',days=[0,1,2,3,4,5,6],time='18:35',every=0,until='19:00')


class Fake(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_POST(self):
        if self.path=='/v1/audio/transcriptions':
            if self.headers.get('Transfer-Encoding','').lower()=='chunked':
                chunks=[]
                while True:
                    n=int(self.rfile.readline().split(b';')[0],16)
                    if not n:
                        self.rfile.readline()
                        break
                    chunks.append(self.rfile.read(n))
                    assert self.rfile.read(2)==b'\r\n'
                body=b''.join(chunks)
            else:body=self.rfile.read(int(self.headers['Content-Length']))
            self.server.audio.append(body)
            self.send_response(self.server.audio_status)
            self.send_header('Content-Type','application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'text':'我想画画'}).encode())
            return
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.calls.append((self.path,dict(self.headers),body))
        raw=body['messages'][1]['content']
        chat='patch' in body['messages'][0]['content']
        if chat:
            last=json.loads(body['messages'][-1]['content'])
            raw=last['input']
        if raw=='慢':
            time.sleep(.4)
        if getattr(self.server,'reject_once',None)==raw:
            self.server.reject_once=None
            self.send_error(503)
            return
        if raw=='拒绝' or (getattr(self.server,'fail_first',False) and len(self.server.calls)==1):
            self.send_error(503)
            return
        outputs={'想读故事':dict(SUGGESTION,title='读故事',days=None,time=None,until=None),
                 '越权':dict(SUGGESTION,reward='礼物',op='accept'),
                 '错时':dict(SUGGESTION,time='27:88'),
                 '空':None,'错日':dict(SUGGESTION,days=[True])}
        content='非JSON' if raw=='乱' else json.dumps(outputs.get(raw,SUGGESTION))
        sample='小月每周一、三、五晚上七点练琴'
        if raw==sample:
            invented=dict(title='练琴1小时',days=[0,2,4],time='19:00',every=0,until='18:00')
            content=json.dumps(invented)
        if chat and raw!='乱':
            patches={sample:dict(title='练琴1小时',duration=60,who='partner',days=[0,2,4],time='19:00'),
                     '我想画画':dict(title='画画',who='me',days=[0,1,2,3,4],time='08:00'),
                     '七点':dict(time='07:00'),'工作日':dict(days=[0,1,2,3,4]),
                     '晚上七点':dict(time='19:00'),'周三休息':dict(days=[2]), # deliberately inverted
                     '除周三外':dict(days=[2]),'不要周五':dict(days=[4]),'仅周三':dict(days=[0,4]),
                     '我每周一、三、五19:30练琴20分钟':dict(days=[0,2,4],time='19:30',who='me',title='练琴'),
                     '越权':dict(op='accept',reward='玩具'),'慢':dict(title='晚返回'),
                     '明天':dict(days=[0]),'纽约时间晚上八点':dict(time='20:00')}
            patches['小河每周一、三、五晚上七点练琴']=dict(title='小河练琴1小时',duration=60,days=[0,2,4],time='19:00')
            if '，' in raw and '半小时' in raw:
                # Intentionally wrong weekday/time, duration, and actor.
                patches[raw]=dict(days=[2],time='20:00',duration=60,who='partner')
            if raw=='晚半小时' and len(body['messages'])>2 and last['draft'].get('time')=='19:00':
                patches[raw]=dict(time='19:30')
            patches.update(getattr(self.server,'patches',{}))
            content=json.dumps(dict(patch=patches.get(raw,{}),ask=getattr(self.server,'asks',{}).get(raw,'none')))
        if raw.startswith('[') and hasattr(self.server,'selection'):
            content=json.dumps(self.server.selection)
        packet=json.dumps({'id':'fixture','object':'chat.completion','created':1,'model':'fiction-test','choices':[{'index':0,'finish_reason':'stop','message':{'role':'assistant','content':content}}]}).encode()
        try:
            self.send_response(200)
            self.send_header('Content-Type','application/json')
            self.end_headers()
            self.wfile.write(packet)
        except (BrokenPipeError,ConnectionResetError):
            pass


@contextmanager
def fixture():
    with ThreadingHTTPServer(('127.0.0.1',0),Fake) as server:
        server.calls=[]
        server.audio=[]
        server.audio_status=200
        server.config=dict(port=server.server_port,name='fiction-test')
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            yield server
        finally:
            server.shutdown()
