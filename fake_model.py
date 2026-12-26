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
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.calls.append((self.path,dict(self.headers),body))
        raw=body['messages'][1]['content']
        if raw=='慢':
            time.sleep(.4)
        if raw=='拒绝':
            self.send_error(503)
            return
        outputs={'越权':dict(SUGGESTION,reward='礼物',op='accept'),
                 '错时':dict(SUGGESTION,time='27:88'),
                 '空':None,'错日':dict(SUGGESTION,days=[True])}
        content='非JSON' if raw=='乱' else json.dumps(outputs.get(raw,SUGGESTION))
        packet=json.dumps({'choices':[{'message':{'content':content}}]}).encode()
        try:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(packet)
        except (BrokenPipeError,ConnectionResetError):
            pass


@contextmanager
def fixture():
    with ThreadingHTTPServer(('127.0.0.1',0),Fake) as server:
        server.calls=[]
        server.config=dict(port=server.server_port,name='fiction-test')
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            yield server
        finally:
            server.shutdown()
