"""Offline only. Launch without a key, then simulate a configured status in the browser."""
import tempfile
from java_verify import Java
from screenshots import api
from playwright.sync_api import sync_playwright, expect
from e2e import click, fits

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    java=Java(tmp)
    try:
        java.start(missing_key=True)
        with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
            a,b=[browser.new_page(viewport={'width':390,'height':844}) for _ in range(2)]
            for p in (a,b):
                p.goto(java.url)
                p.wait_for_selector('#create')
            api(a,'create',name='云',zone='UTC')
            api(b,'join',name='山',code=api(a,'invite',kind='partner')['code'])
            status=api(a,'status')
            assert status['missingModelKey'] and status['model'] is None
            a.reload()
            click(a,'我的设备')
            expect(a.locator('#modelStatus')).to_contain_text('未获得 OPENAI_API_KEY')
            click(a,'关闭')
            click(a,'＋ 新约定')
            expect(a.locator('#ai')).to_be_hidden()
            click(a,'练琴')
            expect(a.locator('[name=title]')).to_have_value('练琴20分钟')
            click(a,'关闭')
            print('PASS: Spring Boot OpenAI mode without environment variable, no model button, rules working')
            requests=[]
            def route(req):
                op=req.request.post_data_json['op']
                requests.append(op)
                if op=='status':
                    req.fulfill(json=dict(status,missingModelKey=False,canAdvise=True,
                        model=dict(provider='openai',name='fixture')))
                else:
                    req.abort()
            a.route('**/api',route)
            a.reload()
            click(a,'我的设备')
            expect(a.locator('#modelStatus')).to_contain_text('api.openai.com')
            click(a,'关闭')
            click(a,'＋ 新约定')
            expect(a.locator('#availability')).to_contain_text('可能产生费用')
            expect(a.locator('#ai')).to_be_visible()
            click(a,'练琴')
            click(a,'帮我找空档')
            a.locator('#options summary').click()
            expect(a.locator('#options')).to_contain_text('api.openai.com')
            fits(a)
            assert requests and set(requests)=={'status'}
            print('PASS: simulated configured UI, official recipient and fee warning, no automatic transmission')
    finally:java.stop()
