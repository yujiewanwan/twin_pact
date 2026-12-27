"""Additional browser scenarios: device layouts, media, midday break, delayed refresh."""
from browser_wait import wait_until
from repo_paths import LEGACY
import tempfile
import threading
from datetime import datetime
from unittest.mock import patch
from playwright.sync_api import sync_playwright, expect
import clips
from server import make_server
from test_v2 import fixture
from e2e import click, fits
from screenshots import api


def run(browser,url,clock):
    def at(value):
        clock.time.return_value=datetime.fromisoformat('2026-06-'+value+'+08:00').timestamp()
    at('10T08:55')
    a=browser.new_page(viewport={'width':390,'height':844},has_touch=True,is_mobile=True)
    b=browser.new_page(viewport={'width':768,'height':1024},has_touch=True,is_mobile=True)
    errors=[]
    for p in [a,b]:
        p.on('pageerror',lambda err:errors.append(str(err)))
        p.goto(url)
        p.wait_for_selector('#create')
    api(a,'create',name='南',zone='Asia/Shanghai')
    api(b,'join',name='北',code=api(a,'invite',kind='partner')['code'])
    for name in ['走路','画画','读故事','听故事']:
        old=api(b,'propose',title=name,days=list(range(7)),every=60 if name=='走路' else 0,
                time='09:00',until='14:00',lunch=True,who=0,reward='选择故事')
        api(a,'accept',id=old['seq'])
    for p in [a,b]:
        p.reload()
        p.wait_for_selector('article')
    expect(a.get_by_text('09:00 提醒').first).to_be_visible()
    at('10T09:00')
    expect(a.locator('#intro')).to_contain_text('现在可以做',timeout=9500)
    expect(b.get_by_role('button',name='提醒一下').first).to_be_visible(timeout=9000)
    click(b,'提醒一下')
    expect(a.get_by_text('伙伴给你加油，记得这次约定')).to_be_visible(timeout=9000)
    click(a,'10 分钟后提醒')
    expect(a.get_by_text('提醒已推迟')).to_be_visible()
    at('10T09:11')
    expect(a.get_by_text('提醒已推迟')).to_have_count(0,timeout=9000)
    click(a,'我的设备')
    with a.expect_download() as download:
        click(a,'导出七天提醒')
    assert 'BEGIN:VALARM' in download.value.path().read_text()
    click(a,'关闭')
    click(a,'我完成了')
    expect(a.get_by_text('10:00 提醒')).to_be_visible()
    if clips.ENABLED:
        for idx,ext in enumerate(['mp4','wav','m4a']):
            tag='video' if not idx else 'audio'
            label='视频' if not idx else '语音'
            mime=['video/mp4','audio/wav','audio/mp4'][idx]
            click(a,'短片 / 语音')
            a.set_input_files('#clipPick',dict(name='file.'+ext,mimeType=mime,buffer=fixture(ext)))
            expect(a.locator('#sendClip')).to_be_disabled()
            fits(a)
            a.check('#agreeClip')
            expect(a.locator('#sendClip')).to_be_enabled()
            click(a,'分享片段并完成打卡')
            expect(a.locator('dialog')).not_to_be_visible(timeout=10000)
            click(b,'查看'+label)
            wait_until(b, "()=>document.querySelector('dialog .evidence')?.readyState>=1")
            assert b.locator('dialog .evidence').evaluate('e=>e.duration>0')
            assert b.locator('dialog .evidence').evaluate("async e=>{await e.play();return !e.paused}")
            fits(b)
            click(b,'关闭')
            click(a,'查看'+label)
            a.once('dialog',lambda d:d.accept())
            click(a,'删除'+label)
            expect(b.get_by_text('查看'+label)).to_have_count(0,timeout=9000)
            print('PASS: synthetic',ext,'opt-in, partner playback, deletion')
    at('11T08:50')
    expect(a.get_by_text('昨天没做完的')).to_be_visible(timeout=9000)
    click(a,'补做完成')
    expect(b.get_by_text('14:00 · 已补做')).to_be_visible(timeout=9000)
    click(b,'约定')
    click(b,'商量调整')
    b.fill('[name=title]','走路和拉伸')
    click(b,'发给伙伴确认')
    click(a,'约定 1')
    click(a,'同意')
    expect(a.get_by_text('明天开始')).to_be_visible()
    at('12T11:05')
    click(a,'今天')
    expect(a.get_by_role('heading',name='走路和拉伸',exact=True)).to_be_visible(timeout=9000)
    old=a.locator('article').filter(has=a.get_by_role('heading',name='走路',exact=True))
    expect(old).to_have_count(1)
    expect(old).to_contain_text('昨天')
    click(a,'足迹')
    click_summary=a.locator('summary').filter(has_text='七天小结')
    click_summary.click()
    expect(a.locator('details.box')).to_contain_text('含补做')
    click(a,'今天')
    for width in [320,375,390,430,768,820,1024,1280,1440]:
        a.set_viewport_size({'width':width,'height':768})
        fits(a)
        click(a,'＋ 新约定')
        fits(a)
        a.fill('#phrase','工作日早上九点到下午五点每隔一小时走路，午休')
        click(a,'用本地规则')
        expect(a.locator('[name=until]')).to_have_value('17:00')
        expect(a.locator('[name=lunch]')).to_be_checked()
        fits(a)
        click(a,'关闭')
    a.context.set_offline(True)
    expect(a.locator('#sync')).to_be_visible(timeout=9500)
    a.context.set_offline(False)
    expect(a.locator('#sync')).not_to_be_visible(timeout=9500)
    assert not errors,errors
    print('PASS: clock, calendar, makeup, revision, 9 widths, offline/online')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw,patch('server.time') as clock:
        server=make_server(tmp+'/test.sqlite',port=0)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,'http://%s:%s'%server.server_address,clock)
        finally:
            server.shutdown()
            server.server_close()
