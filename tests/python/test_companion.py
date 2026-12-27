"""Synthetic pair, real HTTP authorization and room writes."""
from test_pact import PairCase, PLAN
from unittest.mock import patch
from datetime import datetime


class Companion(PairCase):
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

    def test_expire_and_withdraw(self):
        with patch('server.time') as clock:
            clock.time.return_value=datetime.now().timestamp()
            args=self.prepare()
            self.call('b','ask',**args,kind='walk')
            clock.time.return_value+=86400
            self.call('a','respond',409,**args,reply='now')
            args['day']=self.call('a','status')['day']
            self.call('b','ask',**args,kind='help')
            self.call('b','withdraw',**args)
            self.call('a','respond',409,**args,reply='later')
