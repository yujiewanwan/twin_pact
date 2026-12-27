"""Read a synthetic pre-Java room and sessions without shipping a second backend."""
import hashlib
import json
import sqlite3
import tempfile
import time
from datetime import datetime
from zoneinfo import ZoneInfo
from java_verify import Java
from contracts import PairCase


def seed(case,path):
    # Shape captured from a disposable pair on 20c960a. Keep independent
    # of the current schema and Java writers so incompatible changes fail.
    now=datetime.now(ZoneInfo('Asia/Shanghai'))
    day=now.date().isoformat()
    record=dict(note='故事',madeUp=False,when=now.isoformat(timespec='minutes'))
    task=dict(title='散步',who=1,days=list(range(7)),time='09:00',every=0,
              reward='一起看电影',missed='一起商量，可以补做或调整',id=1,author=0,
              state='active',records={day:{'09:00':record}},rewards={day:[]},start=day)
    room=dict(zone='Asia/Shanghai',names=['蓝','绿'],tasks=[task],seq=1,revision=6)
    case.cookies={}
    with sqlite3.connect(path) as db:
        db.executescript("""
        CREATE TABLE rooms(id INTEGER PRIMARY KEY,body TEXT);
        CREATE TABLE sessions(hash TEXT PRIMARY KEY,room INTEGER,person INTEGER,expires INTEGER);
        CREATE TABLE invites(hash TEXT PRIMARY KEY,room INTEGER,person INTEGER,expires INTEGER);
        CREATE TABLE photos(id INTEGER PRIMARY KEY AUTOINCREMENT,room INTEGER,body BLOB);
        CREATE TABLE receipts(room INTEGER,person INTEGER,ref TEXT,body TEXT,created REAL,PRIMARY KEY(room,person,ref));
        """)
        db.execute('INSERT INTO rooms VALUES(1,?)',(json.dumps(room),))
        for i,person in enumerate(('a','b')):
            token=hashlib.sha256(('test-fixture-'+person).encode()).hexdigest().upper()
            case.cookies[person]='tp='+token
            db.execute('INSERT INTO sessions VALUES(?,1,?,?)',
                       (hashlib.sha256(token.encode()).hexdigest(),i,int(time.time())+900))
    return day


with tempfile.TemporaryDirectory() as tmp:
    java=Java(tmp)
    case=PairCase()
    case.server=java
    day=seed(case,java.path)
    args=dict(day=day,id=1,at='09:00')
    try:
        java.start()
        task=case.call('a','verify',**args)['tasks'][0]
        assert task['records'][day]['09:00']['note']=='故事'
        case.call('a','reward',day=day,id=1)
        java.start()
        task=case.call('b','reward',day=day,id=1)['tasks'][0]
        assert task['records'][day]['09:00']['verify']
        assert task['rewards'][day]==[0,1]
        print('PASS pre-Java SQLite fixture, sessions, notes, verification, restart, two votes')
    finally:
        java.stop()
