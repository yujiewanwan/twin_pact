"""Isolated browser run. No network calls outside the local test server."""
from repo_paths import LEGACY
import tempfile
import io
from PIL import Image
import threading
from playwright.sync_api import sync_playwright, expect
from server import make_server
from fake_model import fixture


def click(page,name):
    page.get_by_role('button',name=name,exact=True).first.click(timeout=8500)


def fits(page):
    assert page.evaluate('''() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll("dialog[open],article,main")].every(e=>e.scrollWidth<=e.clientWidth+1)''')
    assert page.evaluate('''() => [...document.querySelectorAll('button')].every(
      b=>!b.offsetHeight||(b.offsetHeight>=44&&b.offsetWidth>=44))''')


def run(browser,url,server):
    errors=[]
    def open_page(w,h):
        p=browser.new_page(viewport=dict(width=w,height=h),has_touch=w<1000)
        p.on('pageerror',lambda err:errors.append(str(err)))
        p.on('console',lambda msg:errors.append(msg.text+' '+msg.location.get('url','')) if msg.type=='error' else None)
        p.set_default_timeout(9500)
        p.goto(url)
        fits(p)
        return p
    a,b,c=open_page(1440,900),open_page(768,1024),open_page(390,844)
    a.fill('#create [name=name]','海星')
    a.fill('[name=zone]','Asia/Shanghai')
    click(a,'创建空间')
    click(a,'邀请伙伴')
    b.fill('[name=code]',a.locator('#code').inner_text())
    b.fill('#join [name=name]','小树')
    click(b,'连接')
    click(a,'关闭')
    click(a,'我的设备')
    click(a,'生成我的设备码')
    c.fill('[name=code]',a.locator('#code').inner_text())
    click(c,'连接')
    click(a,'关闭')
    click(c,'＋ 新约定')
    c.click('#quick')
    expect(c.locator('#ai')).to_be_hidden()
    c.fill('#phrase','每天晚上七点读英语十五分钟')
    click(c,'用本地规则整理')
    expect(c.locator('[name=title]')).to_have_value('读英语15分钟')
    expect(c.locator('[name=time]')).to_have_value('19:00')
    c.locator('#basic summary').click()
    c.select_option('[name=who]','1')
    c.locator('#advanced summary').click()
    c.fill('[name=reward]','一起读漫画')
    fits(c)
    click(c,'发给伙伴确认')
    click(b,'约定 1')
    click(b,'同意')
    click(b,'今天')
    click(b,'文字 / 图片')
    b.fill('textarea','<i>读完啦</i>')
    png=io.BytesIO()
    Image.new('RGB',(64,32),'green').save(png,'PNG')
    b.set_input_files('#pick',dict(name='fiction.png',mimeType='image/png',buffer=png.getvalue()))
    expect(b.locator('#preview img')).to_be_visible()
    expect(b.locator('#submitNote')).to_be_disabled()
    fits(b)
    b.check('#share')
    click(b,'分享图片并完成打卡')
    click(a,'查看图片')
    expect(a.locator('.evidence')).to_be_visible()
    assert a.locator('.evidence').evaluate('(e)=>e.naturalWidth')==64
    expect(a.get_by_text('删除这张图片')).to_have_count(0)
    click(a,'关闭')
    click(a,'确认打卡')
    click(a,'👏 真棒')
    click(a,'足迹')
    click(a,'我确认已兑现')
    click(b,'足迹')
    click(b,'我确认已兑现')
    expect(b.get_by_text('双方已确认兑现')).to_be_visible(timeout=8000)
    expect(b.get_by_text('<i>读完啦</i>')).to_be_visible()
    click(c,'今天')
    click(c,'查看图片')
    fits(c)
    click(b,'查看图片')
    b.once('dialog',lambda dialog:dialog.accept())
    click(b,'删除这张图片')
    expect(c.locator('dialog')).not_to_be_visible(timeout=8500)
    expect(c.get_by_text('查看图片')).to_have_count(0)
    expect(c.get_by_text('<i>读完啦</i>')).to_be_visible()
    click(b,'＋ 新约定')
    b.click('#quick')
    click(b,'工作日走一走')
    expect(b.locator('[name=every]')).to_have_value('60')
    b.locator('#basic summary').click()
    b.select_option('[name=who]','0')
    b.locator('#advanced summary').click()
    b.fill('[name=every]','0')
    for box in b.locator('.days input').all():
        if not box.is_checked():
            box.locator('..').click()
    click(b,'发给伙伴确认')
    click(c,'约定 1')
    click(c,'同意')
    click(c,'今天')
    click(c,'我完成了')
    expect(b.get_by_text('等确认')).to_be_visible()
    click(b,'今天')
    expect(b.get_by_role('button',name='确认打卡')).to_be_visible(timeout=8500)
    for w,h in [(320,640),(390,844),(768,1024),(1024,768),(1440,900)]:
        c.set_viewport_size(dict(width=w,height=h))
        fits(c)
    with fixture() as model:
        # Java reads its model configuration at startup. Park active pages
        # during the deliberate restart so their pollers do not hit a closed port.
        restart=getattr(server,'restart_for_model',False)
        if restart:
            for page in (a,b,c):
                page.goto('about:blank')
        server.model=model.config
        if restart:
            c.goto(url)
        else:
            c.reload()
        click(c,'＋ 新约定')
        c.click('#quick')
        expect(c.locator('#availability')).to_contain_text('fiction-test')
        c.locator('#modelEntry summary').click()
        c.fill('#phrase','读故事')
        assert not model.calls
        click(c,'同意发送这句话，请模型起草')
        expect(c.locator('[name=title]')).to_have_value('读星星故事')
        expect(c.locator('#hint')).to_contain_text('AI 模型草稿')
        assert len(model.calls)==1
        click(c,'重新说一句')
        c.fill('#phrase','乱')
        click(c,'同意发送这句话，请模型起草')
        expect(c.locator('#hint')).to_contain_text('未生成模型草稿')
        expect(c.locator('[name=title]')).to_have_value('读星星故事')
        assert len(errors)==1 and '502' in errors[0],errors
        errors.clear()
        c.fill('#phrase','每天练琴')
        click(c,'用本地规则整理')
        expect(c.locator('[name=title]')).to_have_value('练琴')
        assert len(model.calls)==2
        click(c,'关闭')
        click(c,'约定')
        expect(c.get_by_text('读星星故事')).to_have_count(0)
    assert not errors,errors
    print('PASS: pair, device, drafts, two-way agreement, check-ins, note, review, reward, private photo and deletion, model fallback, five layouts')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        server=make_server(tmp+'/test.sqlite',port=0)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,'http://%s:%s'%server.server_address,server)
        finally:
            server.shutdown()
            server.server_close()
