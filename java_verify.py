"""Synthetic contract tests against the packaged Java service, no external calls."""
import os, subprocess, tempfile, socket, time, unittest, sys
from pathlib import Path
from playwright.sync_api import sync_playwright
import test_pact, test_companion, test_v2, e2e, race, companion_e2e

class Java:
    restart_for_model=True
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
        args=['java','-jar','target/twin-pact-4.1.1.jar','--pact.database='+self.path,
              '--server.port='+str(self.server_address[1]),'--logging.level.root=ERROR']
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

    # e2e.run switches from default-off to its synthetic fixture. Restart on the same db.
    model=property(fset=start)

def contracts(java):
    class AgainstJar(test_pact.PairCase):
        server=java
        @classmethod
        def setUpClass(cls):pass
        @classmethod
        def tearDownClass(cls):pass
        def test_default_off(self):
            self.assertIsNone(self.call('a','status')['model'])
            self.call('a','suggest',503,phrase='散步',consent=True)
        def test_calendar(self):
            self.call('a','propose',**dict(test_pact.PLAN,every=0))
            self.call('b','accept',id=1)
            self.assertEqual(self.call('a','calendar')['count'],0)
            text=self.call('b','calendar')['ics']
            self.assertIn('BEGIN:VALARM',text)
            self.assertNotIn('散步',text)
    for source,names in [(test_pact.Flow,'access device concurrent_join decline_retire private_photos'),
                         (test_v2.Reliability,'writes stale_tab clips'),
                         (test_companion.Companion,'roles_and_isolation opt_out')]:
        for name in names.split():
            setattr(AgainstJar,'test_'+name,getattr(source,'test_'+name))
    AgainstJar.prepare=test_companion.Companion.prepare
    result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(AgainstJar))
    if not result.wasSuccessful():raise SystemExit(1)

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        java=Java(tmp)
        try:
            java.start()
            contracts(java)
            if '--http' not in sys.argv:
                with sync_playwright() as pw, pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                    if '--pair' not in sys.argv:
                        race.photo_race(browser,java.url,False)
                        companion_e2e.run(browser,java.url)
                    e2e.run(browser,java.url,java)
        finally:
            java.stop()
