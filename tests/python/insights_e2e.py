"""Synthetic multi-day records in an isolated SQLite file and a loopback model fixture."""
from repo_paths import screenshot
from datetime import date, timedelta
import json, sqlite3, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from java_verify import Java
from fake_model import fixture
from screenshots import api
from e2e import click, fits


def run(browser, java, model):
    errors=[]
    a,b=[browser.new_page(viewport=dict(width=w,height=900)) for w in [390,768]]
    for p in (a,b):
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(java.url)
        p.wait_for_selector('#create')
    api(a,'create',name='星星',zone='Asia/Shanghai')
    api(b,'join',name='云朵',code=api(a,'invite',kind='partner')['code'])
    for name,at in [('练琴 20 分钟','18:30'),('散步 15 分钟','19:00')]:
        t=api(b,'propose',title=name,time=at,who=0,every=0,days=list(range(7)))
        api(a,'accept',id=t['seq'])
    today=date.fromisoformat(api(a,'status')['day'])
    with sqlite3.connect(java.path) as db:
        room=json.loads(db.execute('select body from rooms').fetchone()[0])
        for idx,t in enumerate(room['tasks']):
            t['start']=str(today-timedelta(days=16))
            for j in range(1,15):
                if idx==1 and not j%3:continue
                day=str(today-timedelta(days=j))
                t['records'][day]={t['time']:dict(when=day+('T18:50' if not idx else 'T19:02')+'+08:00',
                    madeUp=False,note='PRIVATE_TEST',cheer=j%2==0)}
        room['revision']+=1
        db.execute('update rooms set body=?',(json.dumps(room),))
    a.reload()
    initial=api(a,'status')
    click(a,'足迹')
    a.locator('#weeklyReport').click()
    click(a,'上周')
    expect(a.locator('.habit').first).to_contain_text('7 / 7')
    expect(a.locator('.habit').first).to_contain_text('晚 20 分钟')
    assert not model.calls
    model.selection={'choice':0,'action':1}
    def choose(p,selector='dialog .assistant'):
        root=p.locator(selector)
        root.locator('summary').click()
        root.get_by_role('button',name='同意发送这组数字').click()
    choose(a,'#weekAI')
    expect(a.locator('#weekAI')).to_contain_text('AI 选编')
    choose(a,'#habitAI')
    expect(a.locator('#habitAI')).to_contain_text('AI 关注')
    for width in [320,390,768,1440]:
        a.set_viewport_size(dict(width=width,height=900))
        fits(a)
    a.set_viewport_size(dict(width=390,height=900))
    a.locator('dialog').evaluate('x=>x.scrollTop=0')
    a.screenshot(path=screenshot('weekly.png'))
    model.selection={'choice':0,'action':2}
    click(a,'调整本机提醒')
    choose(a)
    expect(a.locator('#remindAI')).to_contain_text('AI 参考')
    expect(a.locator('#lead')).to_have_value('0')
    a.select_option('#lead','smart')
    a.check('#quiet')
    click(a,'保存本机提醒')
    a.reload()
    click(a,'我的设备')
    click(a,'我的提醒')
    expect(a.locator('#lead')).to_have_value('smart')
    expect(a.locator('#quiet')).to_be_checked()
    fits(a)
    click(a,'关闭')
    click(a,'＋ 新约定')
    a.fill('[name=title]','阅读 10 分钟')
    click(a,'帮我找空档')
    expect(a.locator('#options')).to_contain_text('重叠')
    fits(a)
    assert a.locator('[data-slot]').count()>=2
    choose(a)
    expect(a.locator('#options')).to_contain_text('AI 建议选')
    expect(a.locator('[name=time]')).to_have_value('19:00')
    a.locator('#arrange').evaluate('e=>e.scrollIntoView({block:"start"})')
    a.screenshot(path=screenshot('arrange.png'))
    a.locator('[data-slot]').first.click()
    assert a.input_value('[name=time]')!='19:00'
    model.selection={'choice':0,'action':1,'op':'done'}
    click(a,'帮我找空档')
    choose(a)
    expect(a.locator('#options')).to_contain_text('AI 暂不可用')
    assert len(model.calls)==5
    for _,headers,request in model.calls:
        assert not any(k in headers for k in ('Authorization','Cookie'))
        raw=request['messages'][1]['content']
        assert all(type(v) is int for row in json.loads(raw) for v in row)
        assert not any(s in str(request) for s in ('PRIVATE_TEST','星星','练琴','散步','阅读'))
    assert api(a,'status')['revision']==initial['revision']
    click(a,'发给伙伴确认')
    expect(a.locator('dialog')).not_to_be_visible()
    assert api(b,'status')['tasks'][-1]['state']=='pending'
    b.reload()
    click(b,'约定 1')
    click(b,'同意')
    expect(b.get_by_text('没有待确认的约定')).to_be_visible()
    assert api(a,'status')['tasks'][-1]['state']=='active'
    # Deterministic wall-clock snapshot in the browser only, no live service clock change.
    a.evaluate("""()=>{
        const orig=state;
        const first=state.tasks[0];
        const s={...state,scope:state.scope,clock:'18:21',tasks:[{...first,id:998},{...first,id:999}]};
        state=s;
        const msg=document.querySelector('#msg');
        function alertAt(clock){
          msg.hidden=true;
          s.clock=clock;
          notifyDue(s);
          return msg.hidden?'':msg.textContent;
        }
        try{
          if(!alertAt('18:21').includes('等 2 项'))throw Error('grouping');
          if(alertAt('18:21'))throw Error('duplicate early');
          if(!alertAt('18:30').includes('到时间啦'))throw Error('due');
          if(alertAt('18:30'))throw Error('duplicate due');
          s.tasks[0].nudge={day:s.day,at:'18:30'};
          if(alertAt('22:00'))throw Error('quiet hours');
        }finally{state=orig}
    }""")
    print('PASS: simulated clock grouped, once-only early and due reminders, overnight quiet suppression')
    assert not errors,errors
    print('PASS: weekly history, timing, per-device reminders, local conflict avoidance, 4 AI selections, numeric-only opt-in, forbidden output fallback, no mutations, paired approval, four widths')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp,fixture() as model,sync_playwright() as pw:
        java=Java(tmp)
        try:
            java.start(model.config)
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,java,model)
        finally:java.stop()
