"""Synthetic browser APIs, fake bytes and loopback transport only. Never open a real microphone."""
from browser_wait import wait_until
from playwright.sync_api import sync_playwright,expect
from pathlib import Path
import tempfile,base64
from fake_model import fixture
from java_verify import Java
from native_e2e import pair,post
from screenshots import api
from e2e import click,fits

MOCK="""()=>{
  window.started=window.stopped=window.localCount=0;
  window.permit=false;
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
    getUserMedia:async options=>{
      if(options.video || !options.audio)throw Error();
      started++;
      if(!permit)throw new DOMException('fake denial','NotAllowedError');
      return {getTracks:()=>[{stop:()=>stopped++}]};
    }
  }});
  window.MediaRecorder=class {
    static isTypeSupported(t){return t==='audio/mp4'}
    start(){this.state='recording'}
    stop(){
      this.state='inactive';
      this.ondataavailable({data:new Blob(['0000ftypisom-FICTION-CLIP'])});
      this.onstop()
    }
  };
  window.SpeechRecognition=class {
    get processLocally(){return this.local}
    set processLocally(v){this.local=v}
    static async available(values){return values.processLocally?'available':'unavailable'}
    start(){if(!this.processLocally||this.lang!=='zh-CN')throw Error();localCount++;this.onstart()}
    stop(){const result=[{transcript:'我想画画'}];result.isFinal=true;this.onresult({results:[result]});this.onend()}
    abort(){}
  };
}"""
def run(browser,j,m):
    a,b=pair(browser,j)
    s=api(a,'status')
    calls=[];errors=[]
    a.on('pageerror',lambda error:errors.append(str(error)))
    a.on('request',lambda req:calls.append(req.post_data_json) if req.url.endswith('/api') and req.post_data_json['op'] in ('chat','transcribe') else None)
    print('Browser capabilities (no permission request)',browser.browser_type.name,browser.version,
      a.evaluate("""()=>({secure:isSecureContext,recorder:!!window.MediaRecorder,
      onDevice:!!window.SpeechRecognition?.available && 'processLocally' in SpeechRecognition.prototype})"""))
    data=dict(op='transcribe',audioConsent=True,audioTarget=s['audioTarget'],format='mp4',scope=s['scope'],
              audio=base64.b64encode(b'0000ftypisom-FICTION-CLIP').decode())
    for page,change,code in [(a,dict(audioConsent=False,consent=True),400),(b,{},401),(a,dict(audioTarget={}),400),
            (a,dict(audio='AAAA'),400),(a,dict(format='webm'),400)]:
        assert post(page,**dict(data,**change))==code,change
    assert not m.audio
    print('PASS wrong device, text-only consent, recipient tampering and invalid clips never reached service')
    calls.clear()
    a.evaluate(MOCK)
    click(a,'＋ 新约定');a.click('#enableChat')
    a.click('#toggleVoice')
    a.click('#record')
    expect(a.locator('#voiceStatus')).to_contain_text('权限被拒绝')
    expect(a.locator('#chatInput')).to_be_enabled()
    assert not calls
    a.evaluate('window.permit=true')
    a.click('#record')
    expect(a.locator('#stopVoice')).to_be_visible()
    expect(a.locator('#chatSend')).to_be_disabled()
    a.click('#stopVoice')
    expect(a.locator('#transcribe')).to_be_disabled()
    assert not calls and not m.audio
    a.check('#audioConsent')
    assert not calls
    a.click('#discardVoice')
    expect(a.locator('#listen')).not_to_have_attribute('src',__import__('re').compile('blob:.*'))
    assert not calls
    click(a,'关闭')
    click(a,'＋ 新约定');a.click('#toggleVoice')
    a.click('#record');a.click('#stopVoice')
    expect(a.locator('#audioConsent')).not_to_be_checked()
    a.check('#audioConsent');fits(a)
    a.click('#transcribe')
    expect(a.locator('#chatInput')).to_have_value('我想画画')
    assert len(calls)==len(m.audio)==1 and not m.calls
    assert set(calls[0])=={'audio','format','audioTarget','audioConsent','op','scope'}
    packet=m.audio[0]
    assert b'FICTION-CLIP' in packet and b'gpt-4o-mini-transcribe' in packet and b'voice.mp4' in packet
    assert all(k not in packet for k in [b'scope',b'history',b'chat',b'draft',b'cookie',b'reward',b'records'])
    expect(a.locator('#chatSend')).to_be_disabled()
    expect(a.locator('#clipReview')).to_be_hidden()
    assert not api(b,'status')['tasks']
    a.fill('#chatInput','小河每周一、三、五晚上七点练琴')
    a.click('#enableChat')
    assert not m.calls
    a.click('#chatSend')
    expect(a.locator('#chatPlan')).to_contain_text('时长待定')
    assert len(m.calls)==1 and '我想画画' not in str(m.calls) and 'FICTION' not in str(m.calls)
    print('PASS record, stop, review, discard, per-clip consent, exact multipart, editable transcript, separate text opt-in and human send')
    m.audio_status=503
    a.click('#record');a.click('#stopVoice')
    expect(a.locator('#audioConsent')).not_to_be_checked()
    a.check('#audioConsent');a.click('#transcribe')
    expect(a.locator('#voiceStatus')).to_contain_text('未成功')
    expect(a.locator('#clipReview')).to_be_hidden()
    assert len(m.audio)==2 and len(m.calls)==1
    a.click('#mic');a.click('#stopVoice')
    expect(a.locator('#chatInput')).to_have_value('我想画画')
    assert a.evaluate('localCount')==1 and len(m.audio)==2 and len(m.calls)==1
    a.click('#record');click(a,'关闭')
    expect(a.locator('dialog')).to_be_hidden()
    wait_until(a, '()=>window.stopped>=4')
    print('PASS transcription failure cleared clip, simulated strictly local recognition, close stops tracks, no silent retry')
    a.evaluate("()=>{window.SpeechRecognition=window.webkitSpeechRecognition=undefined;window.MediaRecorder=undefined}")
    click(a,'＋ 新约定');a.click('#toggleVoice')
    expect(a.locator('#mic')).to_be_hidden();expect(a.locator('#record')).to_be_hidden()
    expect(a.locator('#chatInput')).to_be_enabled()
    click(a,'关闭')
    a.evaluate("Object.defineProperty(window,'isSecureContext',{value:false})")
    click(a,'＋ 新约定');a.click('#toggleVoice')
    expect(a.locator('#localSpeechInfo')).to_contain_text('受信任的 HTTPS')
    expect(a.locator('#mic')).to_be_hidden();expect(a.locator('#record')).to_be_hidden()
    a.fill('#chatInput','我想画画');a.click('#enableChat');a.click('#chatSend')
    expect(a.locator('#chatPlan')).to_contain_text('星期待定')
    assert len(m.audio)==2 and len(m.calls)==2 and not errors,errors
    print('PASS simulated unsupported and insecure context explanation, no mic, text remains usable')

if __name__=='__main__':
    with sync_playwright() as pw:
        for engine,options in [(pw.webkit,{}),(pw.chromium,dict(executable_path='/usr/bin/chromium'))]:
            if engine==pw.webkit and not Path(engine.executable_path).exists():
                print('SKIP WebKit executable absent');continue
            with tempfile.TemporaryDirectory() as tmp,fixture() as m,engine.launch(**options) as browser:
                j=Java(tmp)
                try:
                    j.start(dict(m.config,voice=True))
                    run(browser,j,m)
                finally:j.stop()
