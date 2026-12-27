"""Synthetic contract tests against the packaged Java service, no external calls."""
from repo_paths import TARGET
import os, subprocess, tempfile, socket, time, unittest, sys
from playwright.sync_api import sync_playwright
from contracts import Contracts, PLAN
import race
from fake_model import fixture

class Java:
    jar=TARGET / 'twin-pact-4.4.1.jar'
    def __init__(self,tmp):
        self.path=tmp+'/test.sqlite'
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            self.server_address=sock.getsockname()
        self.url='http://%s:%s'%self.server_address
        self.process=None

    def stop(self):
        if self.process:
            self.process.terminate()
            self.process.wait(timeout=20)

    def start(self,config=None,*,missing_key=False):
        self.stop()
        args=['java','-jar',self.jar,'--pact.database='+self.path,
              '--server.port='+str(self.server_address[1]),'--logging.level.root=ERROR']
        if config and config.get('voice'):args.append('--pact.model.local-transcription=true')
        if config:
            args+=['--pact.model.name='+config['name'],'--pact.model.port='+str(config['port'])]
        args.append('--pact.model.provider='+('openai' if missing_key else 'local'))
        env=os.environ.copy()
        env.pop('OPENAI_API_KEY',None)
        self.process=subprocess.Popen(args,env=env)
        for _ in range(400):
            if self.process.poll() is not None:
                raise RuntimeError('Java startup failed')
            try:
                with socket.create_connection(self.server_address,timeout=.2):return
            except OSError:time.sleep(.1)
        raise TimeoutError('Java service startup')


def contracts(java):
    class AgainstJar(Contracts):
        server=java
        def call(self,person,op,expected=200,origin=None,**data):
            # Seed through a real chat turn and confirmation, never a back door.
            if op=='propose' and expected==200 and not data.get('retire'):
                self.assertEqual(data,dict(PLAN,every=0))
                s=super().call(person,'status')
                return create_plan(lambda op,**kw:super(AgainstJar,self).call(person,op,**kw),s,'散步','09:00')
            return super().call(person,op,expected,origin,**data)
        def test_closed_creation(self):
            self.call('a','propose',403,**PLAN)
            self.call('b','suggest',410,phrase='散步',consent=True)
        def test_approval_replay(self):
            from concurrent.futures import ThreadPoolExecutor
            s=self.call('a','status')
            params=create_plan(lambda op,**kw:self.call('a',op,**kw),s,'散步','09:00',False)
            with ThreadPoolExecutor(4) as pool:
                results=list(pool.map(lambda _:self.call('a','approveDraft',**params),range(4)))
            self.assertTrue(all(len(r['tasks'])==1 for r in results))
            self.call('a','accept',403,id=1)
            self.call('b','accept',id=1)
            self.call('a','propose',base=1,retire=True,**dict(PLAN,every=0))
            self.call('a','accept',403,id=2)
            self.call('b','accept',id=2)
            self.assertIn('stop',self.call('a','status')['tasks'][0])
        def test_calendar(self):
            self.call('a','propose',**dict(PLAN,every=0))
            self.call('b','accept',id=1)
            self.assertEqual(self.call('a','calendar')['count'],0)
            text=self.call('b','calendar')['ics']
            self.assertIn('BEGIN:VALARM',text)
            self.assertNotIn('散步',text)
    result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(AgainstJar))
    if not result.wasSuccessful():raise SystemExit(1)

def create_plan(call,s,title,at,confirm=True,owner=1):
    actor="我" if s["me"]==owner else "伙伴"
    raw=actor+'每天'+at+title+'，不设时长，奖励一起看电影'
    result=call('chat',consent=True,policy='chat-v2',previous='',target=s['model'],zone=s['zone'],
        scope=s['scope'],input=raw,draft={},base=0,history=[],shared=[],shareIds=[])
    assert result['ask']=='none',result
    params=dict(scope=s['scope'],confirm=True,preview=result['preview'])
    return call('approveDraft',**params) if confirm else params

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp,fixture() as m:
        m.patches={actor+'每天'+at+title+'，不设时长，奖励一起看电影':
           dict(title=title,days=list(range(7)),time=at,who='me' if actor=='我' else 'partner',duration='',reward='一起看电影')
           for actor in ('我','伙伴') for title in ('散步','读书','练琴') for at in ('08:00','09:00')}
        java=Java(tmp)
        try:
            java.start(m.config)
            contracts(java)
            if '--http' not in sys.argv:
                with sync_playwright() as pw,pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                    race.photo_race(browser,java.url,create_plan)
        finally:java.stop()
