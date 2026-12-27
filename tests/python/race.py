"""Use against v1 (--legacy) and current. Hold an older status read across a commit."""
from browser_wait import wait_until
from repo_paths import LEGACY
import argparse
import io
import tempfile
import threading
from PIL import Image
from playwright.sync_api import sync_playwright, expect
from server import make_server
from e2e import click
from screenshots import api


def photo_race(browser,url,legacy,create_plan=None):
    a,b=[browser.new_page(viewport={'width':390,'height':844},has_touch=True) for _ in range(2)]
    for p in (a,b):
        p.goto(url)
        p.wait_for_selector('#create')
    api(a,'create',name='春',zone='Asia/Shanghai')
    api(b,'join',name='夏',code=api(a,'invite',kind='partner')['code'])
    for name in ['读书','散步','练琴']:
        task=(create_plan(lambda op,**kw:api(a,op,**kw),api(a,'status'),name,'08:00') if create_plan
              else api(a,'propose',title=name,days=list(range(7)),every=0,time='08:00',who=1))
        api(b,'accept',id=task['seq'])
    for p in (a,b):
        p.reload()
        p.wait_for_selector('article')
    raw=io.BytesIO()
    Image.new('RGB',(36,28),'orange').save(raw,'PNG')
    def compose():
        click(b,'文字 / 图片')
        b.set_input_files('#pick',dict(name='fixture.png',mimeType='image/png',buffer=raw.getvalue()))
        b.check('#share')
        assert not b.locator('textarea').input_value()
    compose()
    # Gate real HTTP responses, never manufacture a success or edit the DOM.
    b.evaluate("""() => {
      const actual=window.fetch.bind(window);
      window.originalFetch=actual;
      window.gates={};
      window.fetch=async (path,init)=>{
        const op=JSON.parse(init.body).op;
        if(op==='done'||op==='status'){
          const result=await actual(path,init);
          await new Promise(resolve=>{window.gates[op]=resolve});
          return result;
        }
        return actual(path,init);
      };
    }""")
    if not legacy:
        # Capture a real older snapshot before writing. Release it AFTER success.
        b.evaluate("()=>document.dispatchEvent(new Event('visibilitychange'))")
        wait_until(b, "()=>!!gates.status")
    click(b,'分享图片并完成打卡')
    wait_until(b, '()=>!!gates.done')
    # Trigger the same status refresh as returning from another tab.
    b.evaluate("()=>document.dispatchEvent(new Event('visibilitychange'))")
    b.wait_for_timeout(450)
    assert b.locator('dialog').is_visible()
    b.evaluate('()=>gates.done()')
    expect(b.locator('dialog')).not_to_be_visible()
    expect(b.locator('#msg')).to_contain_text('已记录')
    first=b.locator('article').first
    print('Before any poll response:',first.inner_text().replace('\n',' / '))
    if legacy:
        b.wait_for_timeout(3150)
        assert first.get_by_text('我完成了').is_visible()
        print('V1 reproduced: success toast but still unchecked after 3.15s under gated polling')
        b.reload()
        expect(b.get_by_text('查看图片')).to_be_visible()
        return
    assert first.get_by_text('查看图片').is_visible()
    assert not first.get_by_text('我完成了').count()
    b.evaluate("()=>{window.fetch=window.originalFetch;gates.status?.()}")
    wait_until(b, '()=>!polling')
    assert first.get_by_text('查看图片').is_visible()
    expect(a.get_by_text('查看图片')).to_be_visible(timeout=9000)
    print('PASS: image only, card updated before toast, stale poll ignored, partner refreshed without reload')
    compose()
    def broken(route):
        if route.request.post_data_json['op']=='done':
            route.fulfill(status=503,json={'error':'暂时不能提交'})
        else:
            route.continue_()
    b.route('**/api',broken)
    click(b,'分享图片并完成打卡')
    expect(b.locator('#msg')).to_have_text('暂时不能提交')
    assert b.locator('#share').is_checked()
    assert b.get_by_text('查看图片').count()==1
    b.unroute('**/api',broken)
    click(b,'分享图片并完成打卡')
    expect(b.get_by_text('查看图片')).to_have_count(2)
    compose()
    def lose(route):
        if route.request.post_data_json['op']=='done':
            route.fetch()
            route.abort()
        else:
            route.continue_()
    b.route('**/api',lose)
    click(b,'分享图片并完成打卡')
    expect(b.locator('#msg')).to_contain_text('连接中断')
    b.unroute('**/api',lose)
    click(b,'分享图片并完成打卡')
    expect(b.get_by_text('查看图片')).to_have_count(3)
    expect(b.locator('dialog')).not_to_be_visible()
    expect(a.get_by_text('查看图片')).to_have_count(3,timeout=9000)
    assert all(len(t['records'])==1 for t in api(a,'status')['tasks'])
    print('PASS: 503 retained preview, retry, lost ACK after commit, no duplicate, both pages updated')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--legacy',action='store_true')
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
        server=make_server(tmp+'/test.sqlite',port=0)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with pw.chromium.launch(executable_path='/usr/bin/chromium') as browser:
                photo_race(browser,'http://%s:%s'%server.server_address,args.legacy)
        finally:
            server.shutdown()
            server.server_close()
