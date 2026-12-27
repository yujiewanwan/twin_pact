"""Synthetic multi-day records in an isolated SQLite file and a loopback model fixture."""
from repo_paths import screenshot
from datetime import date, timedelta
import json, sqlite3, tempfile
from playwright.sync_api import sync_playwright, expect
from java_verify import Java, create_plan
from fake_model import fixture
from browser import api, click, fits


def run(browser, java, model):
    errors=[]
    a,b=[browser.new_page(viewport=dict(width=w,height=900)) for w in [390,768]]
    for p in (a,b):
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(java.url)
        p.wait_for_selector('#create')
    api(a,'create',name='星星',zone='Asia/Shanghai')
    api(b,'join',name='云朵',code=api(a,'invite',kind='partner')['code'])
    model.patches={}
    for name,at in [('练琴','18:30'),('散步','19:00')]:
        model.patches[f'伙伴每天{at}{name}，不设时长，奖励一起看电影']=dict(
            title=name,who='partner',time=at,days=list(range(7)),duration='',reward='一起看电影')
        t=create_plan(lambda op,**kw:api(b,op,**kw),api(b,'status'),name,at,owner=0)
        api(a,'accept',id=t['seq'])
    model.calls.clear()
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
    assert len(model.calls)==3
    for _,headers,request in model.calls:
        assert not any(k in headers for k in ('Authorization','Cookie'))
        raw=request['messages'][1]['content']
        assert all(type(v) is int for row in json.loads(raw) for v in row)
        assert not any(s in str(request) for s in ('PRIVATE_TEST','星星','练琴','散步','阅读'))
    assert api(a,'status')['revision']==initial['revision']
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
    print('PASS: weekly history, timing, per-device reminders, 3 AI selections, numeric-only opt-in, no mutations, four widths')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp,fixture() as model,sync_playwright() as pw:
        java=Java(tmp)
        try:
            java.start(model.config)
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,java,model)
        finally:java.stop()
