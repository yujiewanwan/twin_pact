"""Offline packaged-JAR comparison, synthetic paired identities and model transport."""
from repo_paths import TARGET, screenshot
import json,sys,tempfile
from playwright.sync_api import sync_playwright,expect
from java_verify import Java
from fake_model import fixture
from native_e2e import post
from e2e import click,fits
from screenshots import api

before='--before' in sys.argv
start='小蓝每周一19:00练琴20分钟'
move='改为每周三，晚半小时'
explicit='把练琴从每周一改为每周三19:30，每次20分钟'
base=dict(title='练琴',who='me',time='19:00',days=[0],duration='20分钟')
wed=dict(base,time='19:30',days=[2])

def run(browser,j,m):
    a,b=[browser.new_page(viewport=dict(width=w,height=860)) for w in [390,820]]
    for p in (a,b):
        p.set_default_timeout(8000)
        p.goto(j.url);p.wait_for_selector('#create')
    api(a,'create',name='小蓝',zone='Asia/Shanghai')
    api(b,'join',name='小绿',code=api(a,'invite',kind='partner')['code'])
    a.reload();b.reload()
    m.patches={}
    def chat():
        click(a,'＋ 新约定')
        a.click('#enableChat')
        assert turn(start,base)['draft']==base
    def turn(raw,patch,ask='none',error=False):
        m.patches[raw]=patch
        m.asks={raw:ask}
        a.fill('#chatInput',raw)
        shown=json.loads(a.locator('#chatPayload').text_content())
        n=len(m.calls)
        with a.expect_response(lambda r:r.url.endswith('/api') and r.request.post_data_json['op']=='chat') as r:
            a.click('#chatSend')
        result=r.value.json()
        assert len(m.calls)==n+1
        packet=m.calls[-1][2]['messages']
        history=shown.pop('history')
        assert json.loads(packet[-1]['content'])==shown and shown['shared']==[]
        assert [x['content'] for x in packet[1:-1]]==[v for h in history for v in (h['user'],h['reply'])]
        if error:
            assert not r.value.ok
            expect(a.locator('#chatNote')).to_contain_text('暂不可用')
            assert a.input_value('#chatInput')==raw
            expect(a.locator('#confirmPlan')).to_be_hidden()
            return
        assert r.value.ok,(raw,result)
        expect(a.locator('#chatInput')).to_have_value('')
        assert json.loads(a.locator('#chatPayload').text_content())['draft']==result['draft']
        display=a.locator('#chatPlan').inner_text()
        x=result['draft']
        label='每周'+'、'.join('一二三四五六日'[d] for d in x['days'])
        assert label+' · '+x['time'] in display and x['duration'] in display and '小蓝 · 练琴' in display,display
        assert a.locator('#confirmPlan').is_visible()==(result['ask']=='none')
        print(raw,'model',patch,ask,'=> API+UI',label,x['time'],x['duration'],result['ask'])
        return result
    chat()
    one=turn(move,dict(days=[2],time='19:30'))
    if before:
        assert one['draft']==dict(base,time='19:30') and one['ask']=='clarify'
        two=turn(explicit,dict(days=[2],time='19:30',duration='20分钟'))
        assert two['draft']==one['draft'] and two['ask']=='clarify'
        assert not api(b,'status')['tasks']
        print('PASS reproduced 4.4.0 partial update despite correct fixture, no proposal')
        return
    assert one['draft']==wed and one['ask']=='none'
    from datetime import date,timedelta
    state=api(a,'status')
    today=date.fromisoformat(state['day'])
    day=today+timedelta(days=(2-today.weekday())%7)
    expected=[] if day==today and state['clock']>'19:30' else [f'{day} 周三 · 19:30']
    assert a.locator('#chatDates li').all_text_contents()==expected
    expect(a.locator('#confirmPlan')).to_be_visible()
    fits(a)
    a.screenshot(path=screenshot('441-wednesday.png'),animations='disabled')
    again=turn(explicit,dict(days=[2],time='19:30',duration='20分钟'))
    assert again['draft']==wed and again['ask']=='none'
    assert not api(b,'status')['tasks']
    click(a,'关闭');chat()
    assert turn(explicit,dict(days=[2],time='19:30',duration='20分钟'))['draft']==wed
    plus=turn('再加上每周五',dict(days=[2,4]))
    assert plus['draft']==dict(wed,days=[2,4])
    changed=turn('从星期三换到星期二，提前15分钟',dict(days=[1,4],time='19:15'))
    assert changed['draft']==dict(wed,days=[1,4],time='19:15')
    assert turn('只在周一和周四，时间不变，时长照旧',dict(days=[0,3]))['draft']==dict(base,days=[0,3],time='19:15')
    click(a,'关闭');chat()
    assert turn('奖励一起看书',dict(reward='一起看书'))['terms']['reward']=='一起看书'
    cases=[
        ('晚半小时还是提前15分钟',dict(time='19:30'),'none'),
        ('改到周二，时间不变，晚半小时',dict(days=[1],time='19:30'),'none'),
        ('周三还是周四，晚半小时',dict(days=[2],time='19:30'),'none'),
        ('改为周三，晚半小时，提前10分钟',dict(days=[2],time='19:30'),'none'),
        ('改到星期三，改到星期五，提前15分钟',dict(days=[4],time='18:45'),'none'),
        ('这周三休息，每次10分钟',dict(days=[2],duration='10分钟'),'none'),
        ('从周四改为周五，晚半小时',dict(days=[4],time='19:30'),'none'),
        ('改为周三，七点',dict(days=[2],time='07:00'),'time'),
        ('每次10分钟，周三还是周四，奖励一起画画',dict(days=[2],duration='10分钟',reward='一起画画'),'days'),
        (move,dict(time='19:30'),'none'),
        (move,dict(days=[2],time='20:00'),'none'),
        (move,dict(days=[2],time='19:30',who='partner'),'none'),
        (move,dict(days=[2],time='19:30'),'clarify')]
    scope=api(a,'status')['scope']
    for raw,patch,ask in cases:
        res=turn(raw,patch,ask)
        assert res['draft']==base and res['held'] and res['ask']!='none' and res['terms']['reward']=='一起看书',res
        expect(a.locator('#messages p').last).to_contain_text('保留上一版')
        assert post(a,op='approveDraft',scope=scope,preview=res['preview'],confirm=True)==409
    print('PASS ambiguous inputs, mismatched output and conflicting clauses preserve all fields, terms and shift history')
    m.reject_once=move
    turn(move,dict(days=[2],time='19:30'),error=True)
    assert json.loads(a.locator('#chatPayload').text_content())['draft']==base
    assert not api(b,'status')['tasks']
    after=turn(move,dict(days=[2],time='19:30'))
    assert after['draft']==wed and after['ask']=='none' and after['terms']['reward']=='一起看书'
    repeated=turn('晚30分钟',dict(time='20:00'))
    assert repeated['ask']=='repeat' and repeated['draft']==wed
    print('PASS upstream 503, explicit retry applies delta once, equivalent repeated shift held')
    click(a,'关闭');chat()
    lost=[]
    def drop_response(route):
        op=route.request.post_data_json['op']
        if op not in ['chat','approveDraft']:return route.continue_()
        response=route.fetch()
        assert response.ok
        lost.append((op,response.json()))
        route.abort()
    a.route('**/api',drop_response)
    a.fill('#chatInput',move)
    a.click('#chatSend')
    expect(a.locator('#chatNote')).to_contain_text('暂不可用')
    assert a.input_value('#chatInput')==move
    expect(a.locator('#confirmPlan')).to_be_hidden()
    a.unroute('**/api',drop_response)
    n=len(m.calls)
    assert lost[-1][1]['draft']==wed
    a.click('#chatSend')
    expect(a.locator('#confirmPlan')).to_be_visible()
    assert len(m.calls)==n and json.loads(a.locator('#chatPayload').text_content())['draft']==wed
    assert not api(b,'status')['tasks']
    a.route('**/api',drop_response)
    a.click('#confirmPlan')
    expect(a.locator('#confirmPlan')).to_have_text('重试确认')
    a.unroute('**/api',drop_response)
    assert len(api(b,'status')['tasks'])==1
    a.evaluate("()=>{let e=document.querySelector('#confirmPlan');e.click();e.click()}")
    expect(a.locator('dialog')).to_be_hidden()
    tasks=api(b,'status')['tasks']
    assert len(tasks)==1 and tasks[0]['state']=='pending'
    t=tasks[0]
    assert (t['who'],t['title'],t['days'],t['time'],t['duration'])==(0,'练琴20分钟',[2],'19:30','20分钟')
    assert post(a,op='accept',id=t['id'])==403 and not api(a,'calendar')['count']
    click(b,'约定 1')
    expect(b.locator('article')).to_contain_text('周三 · 19:30')
    click(b,'同意')
    expect(b.locator('nav [data-tab=plans]')).to_have_text('约定')
    assert api(a,'status')['tasks'][0]['state']=='active' and len(m.calls)==n
    print('PASS chat ACK replay without a second AI call, proposal ACK loss and double-click produce one matching row, partner approves independently')
if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp,fixture() as m,sync_playwright() as pw:
        j=Java(tmp)
        if before:j.jar=TARGET / 'twin-pact-4.4.0.jar'
        try:
            j.start(m.config)
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:run(browser,j,m)
        finally:j.stop()
