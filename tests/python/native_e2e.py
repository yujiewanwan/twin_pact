"""4.4 AI-only journey, two separate cookie jars, fake model and synthetic image."""
from repo_paths import screenshot
import tempfile,json,io
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright,expect
from java_verify import Java
from fake_model import fixture
from screenshots import api
from e2e import click,fits

def post(page,**body):
    return page.evaluate("""async body=>(await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).status""",body)

def pair(browser,j):
    pages=[]
    for w in (390,820):
        p=browser.new_page(viewport={'width':w,'height':900},has_touch=True)
        p.set_default_timeout(8500)
        p.goto(j.url);p.wait_for_selector('#create')
        pages.append(p)
    a,b=pages
    api(a,'create',name='小河',zone='Asia/Shanghai')
    api(b,'join',name='小山',code=api(a,'invite',kind='partner')['code'])
    a.reload();b.reload()
    return a,b

def run(browser,j,m):
    a,b=pair(browser,j)
    other=browser.new_page()
    other.goto(j.url)
    errors=[]
    for p in [a,b]:p.on('pageerror',lambda e:errors.append(str(e)))
    click(a,'＋ 新约定')
    assert a.locator('#body form,#manual,#quick,#localTurn,#editWeek,#answers,#body select,#body input[type=time]').count()==0
    expect(a.locator('#chatNote')).to_contain_text('未启用')
    a.fill('#chatInput','我想画画')
    a.click('#refreshModel')
    expect(a.locator('#chatSend')).to_be_disabled()
    expect(a.locator('#confirmPlan')).to_be_hidden()
    assert not m.calls and not api(a,'status')['tasks']
    assert post(a,op='propose',title='禁止',days=[1],time='10:00',every=0,who=0)==403
    assert post(a,op='suggest')==410
    print('PASS disabled AI and old form/API blocked, typed text has no local generator')
    j.start(m.config)
    a.reload();b.reload()
    s=api(a,'status')
    req=dict(op='chat',policy='chat-v2',input='我想画画',scope=s['scope'],consent=True,zone=s['zone'],draft={},
             history=[],shared=[],shareIds=[],target=s['model'],previous='',base=0)
    for p,changes,expected in [(a,dict(consent=False),400),(a,dict(target={}),400),(b,{},401),(other,{},401),
           (a,dict(draft=dict(title='伪造')),409),(a,dict(zone='UTC'),409),(a,dict(shared=[{}]),400)]:
        assert post(p,**dict(req,**changes))==expected,changes
    assert not m.calls
    print('PASS unauthenticated, wrong device, consent, target, zone, shared and fabricated draft blocked before transport')
    initial='小河每周一、三、五晚上七点练琴'
    change='每次20分钟，周三休息，晚半小时'
    daily='我每天晚上七点读书10分钟'
    m.patches={change:dict(days=[0,4],time='19:30',duration='20分钟'),'晚半小时':dict(time='20:00'),
        '改为每天':dict(days=list(range(7))),'改到20:00':dict(time='20:00'),'每次20分钟':dict(duration='20分钟'),
        '周三还是周五':dict(days=[2]),'不设时长':dict(duration=''),'只在周一和周五':dict(days=[0,4]),
        '奖励一起看书':dict(reward='一起看书'),'这周三休息':dict(days=[2]),'我自己':dict(who='me'),
        daily:dict(title='读书',who='me',time='19:00',days=list(range(7)))}
    def open_chat():
        click(a,'＋ 新约定')
        a.click('#enableChat')
    def turn(raw):
        n=len(m.calls);a.fill('#chatInput',raw)
        shown=json.loads(a.locator('#chatPayload').text_content())
        with a.expect_response(lambda r:r.url.endswith('/api') and r.request.post_data_json['op']=='chat') as response:
            a.click('#chatSend')
        assert response.value.ok,(raw,response.value.status,response.value.json())
        expect(a.locator('#chatInput')).to_have_value('')
        assert len(m.calls)==n+1
        messages=m.calls[-1][2]['messages']
        history=shown.pop('history')
        assert json.loads(messages[-1]['content'])==shown
        assert [x['content'] for x in messages[1:-1]]==[v for h in history for v in (h['user'],h['reply'])]
        assert len(history)<=3 and not any(key in str(messages) for key in ('shareIds','scope','records','audioTarget'))
        return response.value.json()
    open_chat()
    m.patches['我每天晚上七点20分钟']=dict(title='模型猜的任务',days=list(range(7)),time='19:00',who='me')
    m.patches['我每周三次晚上七点练琴20分钟']=dict(title='练琴',days=[2],time='19:00',who='me')
    assert turn('我每天晚上七点20分钟')['ask']=='title'
    expect(a.locator('#confirmPlan')).to_be_hidden()
    click(a,'关闭');open_chat()
    assert turn('我每周三次晚上七点练琴20分钟')['ask']=='days'
    expect(a.locator('#confirmPlan')).to_be_hidden()
    click(a,'关闭');open_chat()
    assert turn('我想画画')['ask']=='days'
    assert turn('工作日')['ask']=='time'
    assert turn('七点')['ask']=='time'
    assert turn('晚上七点')['ask']=='duration'
    assert turn('不设时长')['draft']['duration']==''
    assert not api(b,'status')['tasks']
    click(a,'关闭')
    print('PASS invented action and weekday blocked, time of day and explicit no duration via chat')
    n_before=len(m.calls)
    click(a,'＋ 新约定')
    a.fill('#chatInput',initial)
    a.click('#declineChat')
    a.press('#chatInput','Control+Enter')
    expect(a.locator('#chatSend')).to_be_disabled()
    assert len(m.calls)==n_before
    a.click('#enableChat')
    for raw in ('拒绝','乱','越权','没有模型修改'):
        a.fill('#chatInput',raw);a.click('#chatSend')
        expect(a.locator('#chatNote')).to_contain_text('暂不可用')
        expect(a.locator('#chatInput')).to_have_value(raw)
        expect(a.locator('#chatPlan')).to_be_hidden()
        expect(a.locator('#confirmPlan')).to_be_hidden()
    print('PASS refusal, upstream HTTP 503, malformed, unauthorized output and empty patch do not create drafts')
    first=turn(initial)
    assert first['ask']=='duration' and 'duration' not in first['draft'] and first['draft']['title']=='练琴',first
    expect(a.locator('#confirmPlan')).to_be_hidden()
    def approve(p,preview,**kw):
        return post(p,op='approveDraft',scope=api(p,'status')['scope'],preview=preview,confirm=True,**kw)
    assert approve(a,first['preview'])==409
    conflict=turn('每次20分钟，周三休息，晚半小时。')
    assert conflict['ask']=='mismatch' and conflict['held'] and conflict['draft']==first['draft']
    expect(a.locator('#confirmPlan')).to_be_hidden()
    expect(a.locator('#chatPlan')).to_contain_text('时长待定')
    got=turn(change)
    assert got['ask']=='none' and got['draft']==dict(title='练琴',days=[0,4],time='19:30',who='me',duration='20分钟'),got
    assert approve(a,first['preview'])==409
    assert approve(b,got['preview'])==409 and approve(a,got['preview'],title='替换')==400
    for w in (320,390,768,1280):
        a.set_viewport_size(dict(width=w,height=900));fits(a)
        if w==390:a.screenshot(path=screenshot('441-chat.png'),animations='disabled')
    assert turn('这周三休息')['ask']=='days'
    expect(a.locator('#confirmPlan')).to_be_hidden()
    assert turn('只在周一和周五')['draft']['time']=='19:30'
    assert turn('晚半小时')['ask']=='repeat'
    assert turn('改到20:00')['draft']['time']=='20:00'
    assert turn('改为每天')['draft']['days']==list(range(7))
    got=turn('奖励一起看书')
    assert got['terms']['reward']=='一起看书'
    assert not api(b,'status')['tasks']
    expect(a.locator('#chatPlan')).to_contain_text('Asia/Shanghai')
    expect(a.locator('#chatDates li')).not_to_have_count(0)
    a.screenshot(path=screenshot('441-preview.png'),animations='disabled')
    print('PASS real Spring AI message structure via loopback, transcript bounds, clarification, compound, one-off, repeat guard, dates, reward, no writes, four widths')
    a.fill('#chatInput','修改中')
    expect(a.locator('#confirmPlan')).to_be_hidden()
    a.fill('#chatInput','')
    a.evaluate("()=>{const btn=document.querySelector('#confirmPlan');btn.click();btn.click()}")
    expect(a.locator('dialog')).to_be_hidden()
    assert approve(a,got['preview'])==200
    ts=api(b,'status')['tasks']
    assert len(ts)==1 and ts[0]['state']=='pending' and ts[0]['reward']=='一起看书'
    assert post(a,op='accept',id=1)==403 and api(a,'calendar')['count']==0
    rec=dict(id=1,at='20:00',day=api(b,'status')['day'])
    assert post(a,op='done',**rec)!=200 and post(b,op='done',**rec)!=200
    click(b,'约定 1');click(b,'同意')
    expect(b.locator('nav [data-tab=plans]')).to_have_text('约定')
    assert not api(a,'status')['tasks'][0]['records']
    assert post(b,op='done',**rec)==403
    click(a,'今天');click(b,'今天');click(a,'文字 / 图片')
    png=io.BytesIO();Image.new('RGB',(36,32),'green').save(png,'PNG')
    a.set_input_files('#pick',dict(name='fake.png',mimeType='image/png',buffer=png.getvalue()))
    expect(a.locator('#share')).to_be_visible()
    expect(a.locator('#submitNote')).to_be_disabled()
    a.check('#share');a.click('#submitNote')
    click(b,'查看图片')
    assert not api(a,'status')['tasks'][0]['records'][rec['day']]['20:00'].get('verify')
    assert post(a,op='verify',**rec)==403
    click(b,'确认这次打卡')
    expect(b.locator('dialog')).to_be_hidden()
    print('PASS double activation and replay create one pending, author cannot accept, role boundaries, human image upload and separate verification')
    open_chat()
    a.click('#privacyLabel');a.click('#sharedPicker summary')
    a.locator('#sharedList input').check()
    a.fill('#chatInput',daily)
    expect(a.locator('#chatSend')).to_be_disabled()
    a.click('#enableChat');turn(daily)
    packet=m.calls[-1][2]['messages']
    assert json.loads(packet[-1]['content'])['shared']==[dict(days=list(range(7)),time='20:00')]
    assert all(secret not in str(packet) for secret in ['练琴','一起看书','小河','小山','records'])
    a.click('#privacyLabel');a.click('#declineChat')
    expect(a.locator('#chatSend')).to_be_disabled()
    click(a,'关闭')
    click(a,'约定');click(a,'商量调整')
    expect(a.locator('#confirmPlan')).to_be_hidden()
    a.click('#enableChat');turn('晚上七点')
    assert '一起看书' not in str(m.calls[-1][2])
    a.click('#confirmPlan')
    expect(a.locator('dialog')).to_be_hidden()
    ts=api(b,'status')['tasks']
    assert ts[0]['time']=='20:00' and ts[1]['time']=='19:00' and ts[1]['state']=='pending' and ts[1]['reward']=='一起看书'
    api(b,'accept',id=2)
    assert api(a,'status')['tasks'][0]['stop']==api(a,'status')['tasks'][1]['start']
    print('PASS scope re-consent, optional minimal rows only, adjustment preserves private terms and requires second acceptance')
    assert not errors,errors

if __name__=='__main__':
    with sync_playwright() as pw,fixture() as m,tempfile.TemporaryDirectory() as tmp:
        j=Java(tmp)
        try:
            j.start(missing_key=True)
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:run(browser,j,m)
        finally:j.stop()
