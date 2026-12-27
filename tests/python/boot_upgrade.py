"""Pass a trusted, pre-upgrade Boot 3.5.10 JAR. No external model or existing DB."""
from pathlib import Path
import sys
import tempfile
from zipfile import ZipFile
from java_verify import Java, create_plan
from fake_model import fixture
from contracts import PairCase

def check(old):
    with ZipFile(old) as jar:
        assert 'BOOT-INF/lib/spring-boot-3.5.10.jar' in jar.namelist()
    with tempfile.TemporaryDirectory() as tmp, fixture() as m:
        m.patches = {'伙伴每天09:00读书，不设时长，奖励一起看电影':
            dict(title='读书', days=list(range(7)), time='09:00', who='partner', duration='', reward='一起看电影')}
        server = Java(tmp)
        case = PairCase()
        case.server = server
        try:
            server.jar = old
            server.start(m.config)
            case.setUp()
            create_plan(lambda op, **kw: case.call('a', op, **kw), case.call('a', 'status'), '读书', '09:00')
            day = case.call('b', 'accept', id=1)['day']
            args = dict(id=1, day=day, at='09:00')
            case.call('b', 'done', **args, note='虚构练习')
            case.call('a', 'reward', id=1, day=day)
            server.jar = Java.jar
            server.start()
            task = case.call('a', 'verify', **args)['tasks'][0]
            assert task['records'][day]['09:00']['note'] == '虚构练习'
            server.start()
            task = case.call('b', 'reward', day=day, id=1)['tasks'][0]
            assert task['records'][day]['09:00']['verify']
            assert task['rewards'][day] == [0, 1]
            print('PASS Boot 3.5.10 -> 4.2.1: SQLite, sessions, check-in, verification, restart, two votes')
        finally:
            server.stop()

if __name__ == '__main__':
    check(Path(sys.argv[1]).resolve(strict=True))
