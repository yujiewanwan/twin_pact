"""Explicit opt-in live check. Only disposable fixtures, no existing db or user profiles."""
from repo_paths import TARGET
import argparse
import json
import os
from pathlib import Path
import queue
import re
import sqlite3
import subprocess
import tempfile
import threading
from datetime import date, timedelta
from playwright.sync_api import sync_playwright, expect
from screenshots import api
from e2e import click, fits

MODES=('habit','week','remind','schedule')


def seed(a,b,db):
    api(a,'create',name='甲',zone='UTC')
    api(b,'join',name='乙',code=api(a,'invite',kind='partner')['code'])
    for title,at in [('画星星 20 分钟','18:30'),('折纸 15 分钟','19:00')]:
        t=api(b,'propose',title=title,time=at,who=0,every=0,days=list(range(7)))
        api(a,'accept',id=t['seq'])
    today=date.fromisoformat(api(a,'status')['day'])
    with sqlite3.connect(db) as conn:
        room=json.loads(conn.execute('SELECT body FROM rooms').fetchone()[0])
        for i,t in enumerate(room['tasks']):
            t['start']=str(today-timedelta(days=15))
            for n in range(15):
                day=today-timedelta(days=n)
                if i and day.weekday()>=5:continue
                t['records'][str(day)]={t['time']:dict(when=str(day)+('T19:02Z' if i else 'T18:50Z'),
                    note='SYNTHETIC',madeUp=False,cheer=False)}
        room['revision']+=1
        conn.execute('UPDATE rooms SET body=?',(json.dumps(room),))
    a.reload()
    return api(a,'status')


def run(browser,url,db,events,modes):
    a,b=[browser.new_page(viewport={'width':w,'height':880}) for w in [390,768]]
    for p in (a,b):
        p.goto(url)
        p.wait_for_selector('#create')
    initial=seed(a,b,db)
    assert initial['model']==dict(provider='openai',name='gpt-4o-mini')
    names=[t['title'] for t in initial['tasks']]
    totals=[0,0]
    def choose(mode,selector,marker):
        root=a.locator(selector)
        root.locator('summary').click()
        assert 'api.openai.com' in root.inner_text()
        rows=json.loads(root.locator('code').inner_text())
        assert len(rows)<=3 and all(type(x) is int for row in rows for x in row)
        if mode=='habit':
            future=date.fromisoformat(initial['day']).weekday()>=5 and initial['clock']<'19:00'
            assert rows[1]==[10,10,0,4-int(future)]
        if mode=='week':assert rows==[[7,7,0,7,0],[7,5,0,5,0]]
        if mode=='remind':assert [r[1:] for r in rows]==[[20,10],[2,0]]
        if mode=='schedule':assert rows==[[15,15,1],[30,30,1],[45,45,1]]
        assert events.empty()
        with a.expect_response(lambda r:r.url==url+'/api' and r.request.post_data_json.get('op')=='advise',timeout=22000) as pending:
            root.get_by_role('button',name='同意发送这组数字').click()
        res=pending.value
        data=res.request.post_data_json
        assert data['mode']==mode and data['metrics']==rows and data['consent'] is True
        event=events.get(timeout=4)
        print(mode,event,'TwinPact',res.status,flush=True)
        match=re.fullmatch('HTTP 200 input=([0-9]+) output=([0-9]+)',event)
        assert match and res.status==200
        for i,n in enumerate(match.groups()):totals[i]+=int(n)
        result=res.json()
        assert set(result)=={'action','choice'}
        c,act=result['choice'],result['action']
        assert 0<=c<len(rows) and act in (0,1,2)
        out=root.locator('[role=status]')
        expect(out).to_contain_text(marker)
        fits(a)
        current=api(a,'status')
        assert current['revision']==initial['revision'] and current['tasks']==initial['tasks']
        return c,act,out.inner_text()
    for mode in modes:
        print('Testing',mode,flush=True)
        if mode in ('habit','week'):
            click(a,'足迹')
            a.locator('#weeklyReport').click()
            click(a,'上周')
            if mode=='habit':
                c,act,txt=choose(mode,'#habitAI','AI 关注')
                assert c==1 and names[c] in txt and '工作日 10/10' in txt and '周末 0/' in txt
                assert ['继续观察','一小步','换个时间'][act] in txt
            else:
                c,act,txt=choose(mode,'#weekAI','AI 选编')
                count=[7,5][c]
                assert names[c] in txt and f'在 {count} 天里完成了 {count} 次' in txt
                assert ['自己的节奏','目标拆小','哪个时间'][act] in txt
                expect(a.locator('dialog .report')).to_contain_text('12 / 14')
            click(a,'关闭')
        elif mode=='remind':
            click(a,'我的设备')
            click(a,'我的提醒')
            c,act,txt=choose(mode,'#remindAI','AI 参考')
            assert act==2 and c==0
            assert names[c] in txt and ['准时','提前 5 分钟','按每项习惯提前'][act] in txt
            expect(a.locator('#lead')).to_have_value('0')
            value=['0','5','smart'][act]
            a.select_option('#lead',value)
            click(a,'保存本机提醒')
            a.reload()
            click(a,'我的设备')
            click(a,'我的提醒')
            expect(a.locator('#lead')).to_have_value(value)
            click(a,'关闭')
            # Exercise the real frontend scheduler with a synthetic wall clock.
            assert a.evaluate("""v=>{
                const task={...state.tasks[0],id:900,records:{...state.tasks[0].records}};
                delete task.records[state.day];
                const s={...state,tasks:[task]};
                const toast=document.querySelector('#msg');
                function fires(at){
                    toast.hidden=true;s.clock=at;notifyDue(s);return !toast.hidden;
                }
                const time=v==='smart'?'18:20':v==='5'?'18:25':'18:30';
                return !fires('18:19')&&fires(time)&&!fires(time);
            }""",value)
            print('reminder action',act,'saved, simulated clock & dedup OK',flush=True)
        else:
            click(a,'＋ 新约定')
            a.fill('[name=title]','拼图 10 分钟')
            click(a,'帮我找空档')
            c,act,txt=choose(mode,'#options .assistant','AI 建议选')
            slot=a.locator('[data-slot]').nth(c)
            at=slot.inner_text().split()[-1]
            assert at in txt and at=='19:15'
            expect(a.locator('[name=time]')).to_have_value('19:00')
            slot.click()
            expect(a.locator('[name=time]')).to_have_value(at)
            click(a,'发给伙伴确认')
            expect(a.locator('dialog')).not_to_be_visible()
            assert api(b,'status')['tasks'][-1]['state']=='pending'
            b.reload()
            click(b,'约定 1')
            click(b,'同意')
            expect(b.get_by_text('没有待确认的约定')).to_be_visible()
            task=api(a,'status')['tasks'][-1]
            assert task['state']=='active' and task['time']==at and not task['records']
        print(mode,'PASS',flush=True)
    assert events.empty()
    print('input/output',*totals)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--live',action='store_true',required=True)
    parser.add_argument('modes',nargs='+',choices=MODES)
    args=parser.parse_args()
    if not os.getenv('OPENAI_API_KEY') or len(set(args.modes))!=len(args.modes) or not __debug__:return 2
    events=queue.Queue()
    ports=queue.Queue()
    with tempfile.TemporaryDirectory() as tmp:
        db=Path(tmp)/'fixture.sqlite'
        cmd=['java','-Dpact.model.diagnostics=true','-Dpact.model.maxTokens=32','-jar',TARGET / 'twin-pact-4.1.1.jar',
            '--server.address=127.0.0.1','--server.port=0','--pact.database='+str(db),
            '--pact.model.provider=openai','--pact.model.name=gpt-4o-mini','--pact.model.timeout-ms=11000']
        proc=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
        del os.environ['OPENAI_API_KEY']
        def listen():
            for line in proc.stdout:
                m=re.search(r'Tomcat started on port (\d+)',line)
                if m:ports.put(m[1])
                if re.fullmatch(r'PACT_CHECK (HTTP [0-9]{3} [a-z0-9_= -]+|failure=[A-Za-z0-9]+)',line.strip()):
                    events.put(line.strip()[11:])
        threading.Thread(target=listen,daemon=True).start()
        try:
            url='http://127.0.0.1:'+ports.get(timeout=40)
            with sync_playwright() as pw,pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,url,db,events,[m for m in MODES if m in args.modes])
        except Exception as e:
            import traceback
            print('FAIL',type(e).__name__,[x.lineno for x in traceback.extract_tb(e.__traceback__) if x.filename==__file__])
            while not events.empty():print(events.get())
            return 1
        finally:
            proc.terminate()
            proc.wait(timeout=20)
    return 0

if __name__=='__main__':raise SystemExit(main())
