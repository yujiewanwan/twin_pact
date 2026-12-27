"""Repeatable UI evidence from a synthetic pair on an isolated loopback server."""
from browser_wait import wait_until
from repo_paths import LEGACY, TARGET
import argparse
from datetime import datetime
from pathlib import Path
import tempfile
import threading
from unittest.mock import patch
from playwright.sync_api import sync_playwright, expect
from server import make_server
from e2e import click, fits


def api(page,op,**data):
    return page.evaluate("""async args=>{
      const r=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(args)});
      const json=await r.json();
      if(!r.ok)throw Error(json.error);
      return json;
    }""",dict(op=op,**data))


def shoot(page,path):
    wait_until(page, "()=>document.fonts.status==='loaded'")
    wait_until(page, "()=>document.querySelector('#msg').hidden")
    fits(page)
    info=page.evaluate("""()=>{
      const els=[...document.querySelectorAll('button,summary,.days span')].filter(e=>e.offsetWidth);
      return {width:innerWidth,content:document.documentElement.scrollWidth,
        minTarget:[Math.min(...els.map(e=>e.offsetWidth)),Math.min(...els.map(e=>e.offsetHeight))],
        font:getComputedStyle(document.body).fontSize,
        heading:getComputedStyle(document.querySelector('h3')).fontSize};
    }""")
    print(path,info)
    assert min(info['minTarget'])>=44
    page.screenshot(path=str(path),full_page=path.name not in ('phone.png','timer.png','editor.png','history.png'))


def run(browser,url,clock,out):
    day='2026-06-10'
    def hour(h):
        clock.time.return_value=datetime.fromisoformat(f'{day}T{h}:05+08:00').timestamp()
    hour('09')
    a=browser.new_page(viewport=dict(width=1440,height=900))
    b=browser.new_page(viewport=dict(width=768,height=1024),has_touch=True)
    for page in [a,b]:
        page.goto(url)
        page.wait_for_selector('#create')
    api(a,'create',name='海星',zone='Asia/Shanghai')
    api(b,'join',name='小树',code=api(a,'invite',kind='partner')['code'])
    for who,title,start,every,reward in [(0,'起来走一走 · 2 分钟','09:00',60,''),
            (1,'读英语 15 分钟','14:00',0,'一起选一本故事书'),
            (1,'练琴 20 分钟','18:30',0,''),(0,'睡前读书 10 分钟','20:30',0,'')]:
        api([b,a][who],'propose',title=title,who=who,days=list(range(5)),time=start,
            every=every,until='17:00',reward=reward)
        key=api(a,'status')['seq']
        api([a,b][who],'accept',id=key)
    hour('15')
    for i in range(9,15):
        api(a,'done',day=day,id=1,at=f'{i:02}:00')
    api(b,'done',day=day,id=2,at='14:00',note='今天读完了小狐狸的故事！')
    api(a,'cheer',day=day,id=2,at='14:00')
    api(b,'ask',day=day,id=3,kind='listen')
    for page,name in [(a,'desktop'),(b,'ipad')]:
        page.reload()
        expect(page.get_by_text('练琴 20 分钟',exact=True)).to_be_visible()
        shoot(page,out/(name+'.png'))
    a.set_viewport_size(dict(width=390,height=844))
    shoot(a,out/'phone.png')
    click(b,'专注计时')
    click(b,'开始计时')
    shoot(b,out/'timer.png')
    click(b,'结束计时')
    api(a,'respond',day=day,id=3,reply='now')
    api(a,'met',day=day,id=3)
    api(b,'met',day=day,id=3)
    a.reload()
    click(a,'足迹')
    expect(a.get_by_text('一起做过的事')).to_be_visible()
    shoot(a,out/'history.png')
    click(b,'＋ 新约定')
    b.click('#quick')
    b.fill('#phrase','工作日每隔一小时走一走')
    click(b,'用本地规则整理')
    b.select_option('[name=who]','0')
    b.locator('dialog').evaluate('e=>e.scrollTop=0')
    shoot(b,out/'editor.png')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--out',type=Path,default=TARGET / 'screenshots')
    out=parser.parse_args().out
    out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw, patch('server.time') as clock:
        server=make_server(tmp+'/screen.sqlite',port=0)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,'http://%s:%s'%server.server_address,clock,out)
        finally:
            server.shutdown()
            server.server_close()
