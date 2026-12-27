"""Exercise two isolated synthetic accounts and the self-contained demo."""
from repo_paths import LEGACY, TARGET
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from playwright.sync_api import sync_playwright, expect
from screenshots import api, fits, click, make_server


def run(browser, url):
    errors=[]
    def launch(width):
        p=browser.new_page(viewport=dict(width=width,height=880),has_touch=width<900)
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.goto(url)
        p.wait_for_selector('#create')
        return p
    a,b=launch(1280),launch(768)
    api(a,'create',name='水星',zone='UTC')
    api(b,'join',name='小海',code=api(a,'invite',kind='partner')['code'])
    for p in (a,b):
        p.reload()
    click(a,'给伙伴提个约定 →')
    click(a,'练琴')
    expect(a.locator('#review')).to_contain_text('小海 · 练琴20分钟')
    expect(a.locator('[name=time]')).to_have_value('18:30')
    assert not api(b,'status')['tasks']
    a.fill('[name=reward]','一起画画')
    a.select_option('[name=weekly]','2')
    click(a,'发给伙伴确认')
    click(b,'约定 1')
    click(b,'同意')
    click(b,'今天')
    expect(b.locator('.progressNote')).to_contain_text('0 / 2')
    click(b,'陪我一下')
    click(b,'听我弹一段')
    click(a,'今天')
    click(a,'晚点可以')
    click(b,'我们一起做了')
    expect(b.locator('.letter')).to_contain_text('等对方也确认')
    click(a,'我们一起做了')
    expect(b.get_by_text('♥ 今天一起做过了 · 打卡另记')).to_be_visible(timeout=9000)
    assert not api(a,'status')['tasks'][0]['records']
    click(b,'专注计时')
    expect(b.locator('#duration')).to_have_value('20')
    b.fill('#duration','1')
    click(b,'开始计时')
    click(b,'暂停')
    click(b,'关闭')
    b.reload()
    expect(b.locator('.resume')).to_contain_text('暂停中')
    b.locator('.resume').click()
    click(b,'继续')
    b.evaluate('''()=>{const orig=Date.now; Date.now=()=>orig()+70000}''')
    expect(b.locator('.dial')).to_have_text('时间到')
    click(b,'结束计时')
    assert not api(a,'status')['tasks'][0]['records']
    click(b,'我完成了')
    expect(b.locator('.progressNote')).to_contain_text('1 / 2')
    click(b,'足迹')
    b.locator('details.box summary').click()
    click(a,'换句鼓励')
    click(a,'我看到你一直在坚持！')
    expect(b.locator('#view')).to_contain_text('我看到你一直在坚持！',timeout=9000)
    assert b.locator('details.box').evaluate('e=>e.open')
    expect(b.get_by_text('一起做过的事')).to_be_visible()
    for width in (320,390,768,1440):
        b.set_viewport_size(dict(width=width,height=850))
        fits(b)
    print('PASS: draft, timed practice with simulated expiry, reload, paired invitation and memory, weekly progress, specific praise and expanded summary')
    TARGET.mkdir(exist_ok=True)
    subprocess.run([sys.executable,LEGACY / 'demo.py'],cwd=TARGET,check=True)
    demo=browser.new_page(viewport=dict(width=390,height=844))
    demo.on('pageerror',lambda e:errors.append(str(e)))
    demo.context.set_offline(True)
    demo.set_content((TARGET / 'TwinPact-v3-Demo.html').read_text())
    fits(demo)
    click(demo,'好呀，现在')
    click(demo,'我们一起做了')
    click(demo,'切换到小树')
    click(demo,'我们一起做了')
    click(demo,'我完成了')
    click(demo,'足迹')
    expect(demo.get_by_text('一起做过的事')).to_be_visible()
    assert not errors,errors
    print('PASS: offline demo HTML in Chromium, two simulated roles, joint memory and check-in')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        server=make_server(tmp+'/test.sqlite',port=0)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                run(browser,'http://%s:%s'%server.server_address)
        finally:
            server.shutdown()
            server.server_close()
