"""Offline handover and restart test. Both apps use a disposable synthetic DB."""
from repo_paths import LEGACY
import tempfile, threading
from java_verify import Java
from server import make_server
from test_pact import PairCase, PLAN

with tempfile.TemporaryDirectory() as tmp:
    java=Java(tmp)
    old=make_server(java.path,port=0)
    threading.Thread(target=old.serve_forever,daemon=True).start()
    case=PairCase()
    case.server=old
    try:
        case.setUp()
        case.call('a','propose',**dict(PLAN,every=0))
        day=case.call('b','accept',id=1)['day']
        args=dict(day=day,id=1,at='09:00')
        case.call('b','done',**args,note='故事')
    finally:
        old.shutdown()
        old.server_close()
    case.server=java
    try:
        java.start()
        task=case.call('a','verify',**args)['tasks'][0]
        assert task['records'][day]['09:00']['note']=='故事'
        case.call('a','reward',day=day,id=1)
        java.start()
        task=case.call('b','reward',day=day,id=1)['tasks'][0]
        assert task['records'][day]['09:00']['verify']
        assert task['rewards'][day]==[0,1]
        print('PASS: synthetic Python SQLite to Spring Boot, sessions, notes, verification, restart, two reward votes')
    finally:
        java.stop()
