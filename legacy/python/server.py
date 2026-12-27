"""Run locally with python server.py. Optional local media support."""
import argparse
import hashlib
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import sqlite3
import time
from datetime import datetime
from zoneinfo import ZoneInfo, available_timezones
from contextlib import closing
from assistant import suggest
import photos
import clips
from calendar_export import calendar
import re
from model import Problem, require, string, transition

ZONES = available_timezones()
FILES = {'/insights.js':('insights.js','text/javascript'),'/valley.png':('valley.png','image/png'),'/':('index.html','text/html'), '/app.js':('app.js','text/javascript'),
         '/style.css':('style.css','text/css')}


def digest(raw):
    return hashlib.sha256(raw.encode()).hexdigest()


def receipt(db,rid,me,data):
    ref=data.get('requestId')
    if ref is None:
        return False
    require(isinstance(ref,str) and re.fullmatch('[0-9a-f]{32}',ref),'请求编号无效')
    saved=db.execute('SELECT body FROM receipts WHERE room=? AND person=? AND ref=?',
                     (rid,me,ref)).fetchone()
    if saved:
        fingerprint=digest(json.dumps(data,sort_keys=True))
        require(saved[0]==fingerprint,'同一请求内容已变，请先同步',409)
        return True
    return False


def api(db, token, data, stamp, model=None, timeout=5):
    op = data.get('op')
    user = db.execute('SELECT room,person FROM sessions WHERE hash=? AND expires>?',
                      (digest(token),stamp)).fetchone()
    scope=digest(token)[:24]
    if 'scope' in data:
        require(user and scope==data['scope'],'设备身份已变更，请刷新',401)
    if op=='calendar':
        require(user,'请先连接',401)
        room=load_room(db,user[0])
        return calendar(room,user[1],datetime.fromtimestamp(stamp,ZoneInfo(room['zone']))),None
    if op=='suggest':
        require(user,'请先连接',401)
        require(load_room(db,user[0])['names'][1],'请先配对',409)
        return suggest(model,data,timeout),None
    if op == 'status' and not user:
        return {'guest':True}, None
    # Decode outside the write lock. Recheck session and transitions after decoding.
    payload=None
    if op=='done' and ('image' in data or 'clip' in data):
        require(user,'请先连接',401)
        require(data.get('share') is True and ('image' in data)!=('clip' in data),'请确认一份附件')
        if not receipt(db,*user,data):
            candidate=load_room(db,user[0])
            transition(candidate,user[1],data,datetime.fromtimestamp(stamp,ZoneInfo(candidate['zone'])))
            payload=(photos.clean_image(data['image']) if 'image' in data
                     else clips.transcode(data['clip'],data.get('kind')))
    db.execute('BEGIN' if op in ('status','photo') else 'BEGIN IMMEDIATE')
    user = db.execute('SELECT room,person FROM sessions WHERE hash=? AND expires>?',
                      (digest(token),stamp)).fetchone()
    new_token = None
    extra = {}
    if op in ('create','join'):
        require(not user,'请先退出当前设备',409)
        if op=='create':
            zone = string(data,'zone',64)
            require(zone in ZONES, '请选择有效时区')
            name = string(data,'name',12)
            require(name,'请填写昵称')
            room = dict(zone=zone,names=[name,None],tasks=[],seq=0)
            rid = db.execute('INSERT INTO rooms(body) VALUES (?)',(json.dumps(room),)).lastrowid
            me = 0
        else:
            code = string(data,'code',24).replace(' ','').upper()
            row = db.execute('SELECT room,person FROM invites WHERE hash=? AND expires>?',
                             (digest(code),stamp)).fetchone()
            require(row,'邀请码不正确、已使用或已过期',403)
            rid,me = row
            room = load_room(db,rid)
            if me == 2:
                require(not room['names'][1],'已配对',409)
                name = string(data,'name',12)
                require(name and name!=room['names'][0],'请用不同的昵称')
                room['names'][1] = name
                me = 1
            db.execute('DELETE FROM invites WHERE hash=?',(digest(code),))
        new_token = secrets.token_urlsafe(32)
        db.execute('INSERT INTO sessions VALUES (?,?,?,?)',
                   (digest(new_token),rid,me,stamp+90*86400))
    else:
        require(user,'请重新连接',401)
        rid,me = user
        room = load_room(db,rid)
        if op in ('propose','done') and data.get('requestId') is not None:
            if receipt(db,rid,me,data):
                op='status'
            else:
                db.execute('INSERT INTO receipts VALUES (?,?,?,?,?)',
                           (rid,me,data['requestId'],digest(json.dumps(data,sort_keys=True)),stamp))
        if op=='photo':
            return photos.read_or_remove(db,room,rid,me,data),None
        if op=='logout':
            db.execute('DELETE FROM sessions WHERE hash=?',(digest(token),))
            return {'guest':True}, ''
        if op=='revoke':
            db.execute('DELETE FROM sessions WHERE room=? AND person=? AND hash<>?',
                       (rid,me,digest(token)))
            db.execute('DELETE FROM invites WHERE room=? AND person=?',(rid,me))
        elif op=='invite':
            kind = data.get('kind')
            require(kind in ('partner','device'))
            require(kind=='device' or not room['names'][1],'已有伙伴',409)
            target = 2 if kind=='partner' else me
            code = secrets.token_hex(7).upper()
            db.execute('DELETE FROM invites WHERE room=? AND person=?',(rid,target))
            db.execute('INSERT INTO invites VALUES (?,?,?,?)',(digest(code),rid,target,stamp+600))
            extra['code'] = code
        elif op=='removePhoto':
            photos.read_or_remove(db,room,rid,me,data)
        elif op!='status':
            require(room['names'][1],'请先配对',409)
            transition(room,me,data,datetime.fromtimestamp(stamp,ZoneInfo(room['zone'])))
            if payload is not None:
                photos.attach(db,room,rid,data,payload)
    if op!='status':
        room['revision']=room.get('revision',0)+1
        db.execute('DELETE FROM receipts WHERE created<?',(stamp-7*86400,))
        db.execute('UPDATE rooms SET body=? WHERE id=?',(json.dumps(room),rid))
        db.execute('DELETE FROM invites WHERE expires<=?',(stamp,))
        db.execute('DELETE FROM sessions WHERE expires<=?',(stamp,))
    now = datetime.fromtimestamp(stamp,ZoneInfo(room['zone']))
    return dict(room,stamp=int(stamp),scope=digest(new_token or token)[:24],clips=clips.ENABLED,images=photos.ENABLED,model=model,me=me,day=now.date().isoformat(),clock=now.strftime('%H:%M'),**extra),new_token


def load_room(db,rid):
    return json.loads(db.execute('SELECT body FROM rooms WHERE id=?',(rid,)).fetchone()[0])


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def send(self,status,body,mime='application/json',token=None):
        self.send_response(status)
        self.send_header('Content-Type',mime+'; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Security-Policy',
                         "default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header('X-Content-Type-Options','nosniff')
        if token is not None:
            secure = '; Secure' if self.headers.get('Origin','').startswith('https://') else ''
            self.send_header('Set-Cookie',f'tp={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={7776000 if token else 0}{secure}')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/favicon.ico":
            return self.send(204,b"")
        if self.path not in FILES:
            return self.send(404,b'{}')
        file,mime = FILES[self.path]
        self.send(200,(Path(__file__).resolve().parents[2]/'src/main/resources/static'/file).read_bytes(),mime)

    def do_POST(self):
        try:
            require(self.path=='/api',status=404)
            host = self.headers.get('Host','')
            require(host and not self.headers.get('Transfer-Encoding'))
            require(self.headers.get('Origin') in ('https://'+host,'http://'+host)
                    and self.headers.get_content_type()=='application/json','来源不允许',403)
            size = int(self.headers.get('Content-Length','0'))
            require(0<size<=4*((clips.LIMIT+2)//3)+8192, '请求太长',413)
            data = json.loads(self.rfile.read(size))
            require(isinstance(data,dict))
            require(size<=8192 or (data.get('op')=='done' and ('image' in data or 'clip' in data)),'请求太长',413)
            cookie = SimpleCookie(self.headers.get('Cookie','')).get('tp')
            with closing(sqlite3.connect(self.server.path)) as db, db:
                db.execute('PRAGMA secure_delete=ON')
                result,token = api(db,cookie.value if cookie else '',data,time.time(),
                                   self.server.model,self.server.model_timeout)
            self.send(200,json.dumps(result).encode(),token=token)
        except Problem as err:
            self.send(err.status,json.dumps({'error':str(err)}).encode())
        except (ValueError,RecursionError,CookieError):
            self.send(400,b'{}')
        except sqlite3.Error:
            self.send(503,b'{}')


def make_server(path,host='127.0.0.1',port=8000,model=None,model_timeout=5):
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS receipts(room INTEGER,person INTEGER,ref TEXT,body TEXT,created REAL,PRIMARY KEY(room,person,ref));
        CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY AUTOINCREMENT,room INTEGER,body BLOB);
        CREATE TABLE IF NOT EXISTS rooms(id INTEGER PRIMARY KEY,body TEXT);
        CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,room INTEGER,person INTEGER,expires INTEGER);
        CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY,room INTEGER,person INTEGER,expires INTEGER);
        """)
    server = ThreadingHTTPServer((host,port),Handler)
    server.path = path
    server.model = model
    server.model_timeout = model_timeout
    return server


if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('--host',default='127.0.0.1')
    parser.add_argument('--port',default=8000,type=int)
    parser.add_argument('--db',default='pact.sqlite')
    parser.add_argument('--model-port',type=int)
    parser.add_argument('--model-name')
    args=parser.parse_args()
    model=None
    if args.model_port is not None or args.model_name:
        if not (args.model_port and 1<=args.model_port<=65535 and args.model_name):
            parser.error('Set both --model-port and --model-name')
        model=dict(port=args.model_port,name=args.model_name)
    make_server(args.db,args.host,args.port,model).serve_forever()
