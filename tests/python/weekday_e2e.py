"""Synthetic chat through the packaged server and Chromium, no real provider."""
import json,sys,tempfile
from datetime import date,timedelta
from playwright.sync_api import sync_playwright,expect
from java_verify import Java
from fake_model import fixture
from native_e2e import post
from e2e import click
from screenshots import api

first='每周一、三、五7点练琴，20分钟'
fix='我自己。是每周一、三、五晚上7点，不是周二、四、六。'
correction='是周一、三、五晚上7点，不是周二、四、六；我自己练琴'
old=dict(title='练琴',days=[1,3,5],time='07:00',duration='20分钟')
correct=dict(who='me',days=[0,2,4],time='19:00')
def run(browser,j,m):
    a,b=[browser.new_page(viewport=dict(width=w,height=850)) for w in (390,820)]
    for p in (a,b):
        p.set_default_timeout(8000)
        p.goto(j.url);p.wait_for_selector('#create')
    api(a,'create',name='小蓝',zone='Asia/Shanghai')
    api(b,'join',name='小绿',code=api(a,'invite',kind='partner')['code'])
    a.reload();b.reload()
    click(a,'＋ 新约定');a.click('#enableChat')
    def turn(raw,patch,ask="none",error=False):
        m.asks={raw:ask}
        m.patches={raw:patch}
        a.fill('#chatInput',raw)
        payload=json.loads(a.locator('#chatPayload').text_content())
        with a.expect_response(lambda r:r.url.endswith('/api') and r.request.post_data_json['op']=='chat') as r:
            a.click('#chatSend')
        out=r.value.json()
        history=payload.pop('history')
        msg=m.calls[-1][2]['messages']
        assert json.loads(msg[-1]['content'])==payload
        assert [v['content'] for v in msg[1:-1]]==[v for h in history for v in (h['user'],h['reply'])]
        if error:
            assert r.value.status==502
            expect(a.locator('#chatNote')).to_contain_text('已保留原话')
            assert a.input_value('#chatInput')==raw
            assert json.loads(a.locator('#chatPayload').text_content())['draft']==payload['draft']
            expect(a.locator('#confirmPlan')).to_be_hidden()
            assert not api(b,'status')['tasks']
            print('PASS empty proposal 502 retains draft/input')
            return
        assert r.value.ok,r.value.status
        expect(a.locator('#chatInput')).to_have_value('')
        assert json.loads(a.locator('#chatPayload').text_content())['draft']==out['draft']
        print('fixture',patch,'=>',out['draft'],out['ask'],a.inner_text('#chatPlan').splitlines()[1])
        assert not api(b,'status')['tasks']
        return out
    x=turn(first,old)
    if '--before' in sys.argv:
        assert x['draft']==old and '每周二、四、六 · 07:00' in a.inner_text('#chatPlan')
        y=turn(fix,correct)
        assert y['held'] and y['draft']==old
        return
    assert x['draft']==dict(title='练琴',duration='20分钟',days=[0,2,4]) and x['ask']=='time'
    expect(a.locator('#chatPlan')).to_contain_text('每周一、三、五 · 时间待定')
    expect(a.locator('#confirmPlan')).to_be_hidden()
    assert post(a,op='approveDraft',scope=api(a,'status')['scope'],preview=x['preview'],confirm=True)==409
    if '--before-correction' in sys.argv:
        for patch,ask in [(correct,'none'),({},'clarify'),({'time':'19:00'},'none')]:
            y=turn(correction,patch,ask)
            assert y['held'] and y['ask']=='clarify' and y['draft']==x['draft']
            expect(a.locator('#messages p').last).to_contain_text('请说清要替换还是新增')
        turn(correction,{},error=True)
        return
    def restart():
        click(a,'关闭');click(a,'＋ 新约定');a.click('#enableChat')
        assert turn(first,dict(title='练琴',days=[0,2,4]),'time')['draft']==x['draft']
    def blocked(y):
        expect(a.locator('#confirmPlan')).to_be_hidden()
        assert post(a,op='approveDraft',scope=api(a,'status')['scope'],preview=y['preview'],confirm=True)==409
    y=turn(fix,correct)
    assert y['draft']==dict(old,**correct) and y['ask']=='none'
    restart()
    turn(correction,{},error=True)
    y=turn(correction,{},'clarify')
    assert y['held'] and y['draft']==x['draft']
    assert y['ask']=='incomplete'
    expect(a.locator('#messages p').last).to_contain_text('AI 没有返回执行人和时间')
    blocked(y)
    for patch in [dict(correct,who='partner'),dict(correct,time='07:00'),dict(correct,days=[2,5])]:
        y=turn(correction,patch)
        assert y['held'] and y['draft']==x['draft']
        blocked(y)
    y=turn(correction,dict(time='19:00'),'who')
    assert y['draft']==dict(x['draft'],time='19:00') and y['ask']=='who'
    blocked(y)
    assert turn('我自己练琴',dict(who='me'))['draft']==dict(old,**correct)
    restart()
    y=turn(correction,dict(who='me'))
    assert y['draft']==dict(x['draft'],who='me') and y['ask']=='time'
    blocked(y)
    assert turn('晚上7点',dict(time='19:00'))['draft']==dict(old,**correct)
    restart()
    y=turn(correction,correct)
    assert y['draft']==dict(old,**correct) and y['ask']=='none'
    expect(a.locator('#chatPlan')).to_contain_text('每周一、三、五 · 19:00')
    expect(a.locator('#chatPlan')).to_contain_text('小蓝 · 练琴')
    s=api(a,'status')
    today=date.fromisoformat(s['day'])
    dates=[today+timedelta(days=i) for i in range(7) if i or s['clock']<='19:00']
    assert a.locator('#chatDates li').all_text_contents()==[f"{d} 周{'一二三四五六日'[d.weekday()]} · 19:00" for d in dates if d.weekday() in (0,2,4)]
    expect(a.locator('#confirmPlan')).to_be_visible()
    print('PASS weekday correction, preview only, no proposal')
if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp,fixture() as m,sync_playwright() as pw:
        j=Java(tmp)
        if '--before-correction' in sys.argv:
            from pathlib import Path
            j.jar=Path(sys.argv[sys.argv.index('--before-correction')+1]).resolve(strict=True)
        try:
            j.start(m.config)
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:run(browser,j,m)
        finally:j.stop()
