'use strict';
const $ = s => document.querySelector(s);
const dlg = $('dialog');
const week = '一二三四五六日';
const esc = v => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dayOffset = (day,n) => new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const weekday = day => (new Date(day).getUTCDay()+6)%7;
const minutes = t => Number(t.slice(0,2))*60+Number(t.slice(3));
const clock = n => [Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
let state, tab='today', serial=0, timer, lastView='', notified='';
function tell(text){
  clearTimeout(timer);
  const box=$('#msg');
  (dlg.open?dlg:document.body).append(box);
  box.textContent=text;
  box.hidden=false;
  timer=setTimeout(()=>box.hidden=true,3800);
}
function modal(html){
  delete $('#body').dataset.photo;
  $('#body').innerHTML=html;
  dlg.showModal();
  dlg.scrollTop=0;
}
$('.close').onclick=()=>dlg.close();
let writing=false, polling=false, generation=0;
const ref=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
function syncStatus(text){
  $('#sync').hidden=!text;
  $('#syncText').textContent=text;
}
async function request(op, fields={}){
  const status=op==='status', auxiliary=['photo','suggest','calendar'].includes(op);
  const write=!status&&!auxiliary;
  if(status&&(polling||writing))return null;
  if(write&&writing){tell('正在保存上一项，请稍候');return null}
  if(status)polling=true;
  if(write){writing=true;generation++}
  const batch=generation;
  const scope=state?.scope;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),fields.clip?45000:15000);
  try{
    const res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...fields,op,scope:status?undefined:scope}),signal:controller.signal});
    const next=await res.json();
    if(status&&batch!==generation)return null;
    if(!res.ok){
      if(res.status===401){dlg.close();state={guest:true};render()}
      throw Error(next.error||'暂时无法保存，请重试');
    }
    if(auxiliary)return scope===state?.scope?next:null;
    if(scope&&scope!==next.scope){
      dlg.close();tab='today';lastView='';notified='';
    }
    if(scope===next.scope && (state?.revision||0)>(next.revision||0))return null;
    // Apply each successful write before the caller is allowed to report success.
    state=next;
    render();
    syncStatus('');
    return next;
  }catch(e){
    if(status&&batch!==generation)return null;
    const msg=e.name==='Error'?e.message:'连接中断，请检查网络并重试';
    if(!status||$('#sync').hidden)tell(msg);
    if(!auxiliary){
      syncStatus('同步未确认，正在重连');
      $('#foot').textContent='请检查网络或重试';
    }
    return null;
  }finally{
    clearTimeout(timeout);
    if(status)polling=false;
    if(write)writing=false;
  }
}
$('#retry').onclick=()=>request('status');
window.addEventListener('online',()=>request('status'));
window.addEventListener('offline',()=>syncStatus('连接中断，显示上次记录'));
function welcome(){
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai';
  return `<div class="grid"><form class="box" id="create">
    <h2>发起一个约定空间</h2><small>先由一人创建，再邀请另一人。</small>
    <label>我的昵称<input name="name" required maxlength="12" placeholder="用小名就好"></label>
    <label>两人共用的时区<input name="zone" required value="${esc(zone)}" list="zones"></label>
    <datalist id="zones">${[...new Set(['Asia/Shanghai','UTC',...Intl.supportedValuesOf?.('timeZone')||[]])].map(z=>`<option>${esc(z)}</option>`).join('')}</datalist>
    <button class="primary">创建空间</button></form>
    <form class="box" id="join"><h2>我有连接码</h2><small>加入伙伴，或连接自己的另一台设备。</small>
    <label>连接码<input name="code" required maxlength="24" autocomplete="off" placeholder="有效期 10 分钟"></label>
    <label>我的昵称<input name="name" maxlength="12" placeholder="连接自己的设备时留空"></label>
    <button class="primary">连接</button></form></div>`;
}
function button(label,op,t,day='',at='',cls=''){
  return `<button class="${cls}" data-op="${op}" data-id="${t.id}" data-day="${day}" data-at="${at}">${label}</button>`;
}
function times(t,day){
  if(t.state!=='active'||t.start>day||t.stop<=day||!t.days.includes(weekday(day)))return [];
  if(!t.every)return [t.time];
  const out=[];
  for(let m=minutes(t.time);m<=minutes(t.until);m+=t.every){
    if(t.lunch&&m>=720&&m<780)continue;
    if(day!==t.start||m>=(t.fromMinute||0))out.push(clock(m));
  }
  return out;
}
function mark(t,day,at){
  const rec=t.records[day]?.[at];
  if(!rec)return '';
  const other=t.who!==state.me;
  const attachment=rec.kind?(rec.kind==='video'?'视频':'语音'):'图片';
  return `<div class="row"><span class="badge good">${at} · ${rec.madeUp?'已补做':'已打卡'}</span>
    ${rec.verify?'伙伴已确认':other?button('确认打卡','verify',t,day,at):'本人记录'}
    ${rec.cheer?'👏 收到鼓励':other?button('👏 真棒','cheer',t,day,at):''}</div>
    ${rec.photo?(rec.kind||state.images?button('查看'+attachment,'photo',t,day,at):'图片功能已关闭'+(other?'':button('删除这张图片','removePhoto',t,day,at))):''}
    ${rec.note?`<p>${esc(rec.note)}</p>${other?'':button('删除文字','removeNote',t,day,at)}`:''}`;
}
function snoozed(t,at){
  return t.snooze?.day===state.day&&t.snooze.at===at&&t.snooze.until>state.stamp;
}
function daily(t,day){
  const all=times(t,day);
  if(!all.length)return '';
  const left=all.filter(a=>!t.records[day]?.[a]);
  const mine=t.who===state.me, past=day<state.day;
  if(past && !left.length)return '';
  const due=left.filter(a=>past||a<=state.clock);
  const next=due.at(-1)||left[0];
  const nudged=!past&&t.nudge?.day===day;
  const paused=!past&&snoozed(t,next);
  const ready=mine && (due.length>0||!t.every);
  const done=all.filter(a=>!left.includes(a));
  const actions=a=>button(past?'补做完成':'我完成了','done',t,day,a,'primary')+button(state.images?'文字 / 图片':'写一句','note',t,day,a)+(state.clips?button('短片 / 语音','clip',t,day,a):'');
  const extra=due.filter(a=>a!==next);
  return `<article><h3>${esc(t.title)}</h3>
    <span class="badge ${left.length?'':'good'}">${!left.length?'✓ 全部完成':past?'昨天 · 可补做':paused?'提醒已推迟':due.length?'该做啦 · '+next:next+' 提醒'}</span>
    ${all.length>1?`　${done.length} / ${all.length}<progress aria-label="完成进度" value="${done.length}" max="${all.length}"></progress>`:''}
    ${past?`<p>${esc(t.missed)}</p>`:''}
    ${left.length&&ready?`<div class="row">${actions(next)}</div>`:''}
    ${!past&&due.length?mine?
      `${nudged&&t.nudge.at===next&&!paused?'<small>伙伴给你加油，记得这次约定</small>':''}
       ${paused?'':button('10 分钟后提醒','snooze',t,day,next,'later')}`:
      `<div class="row">${nudged?'今天已提醒':button('提醒一下','nudge',t,day,next)}</div>`:''}
    ${extra.length&&mine?`<details><summary>还有 ${extra.length} 次可补记</summary>${extra.map(a=>`<div class="row">${a}${actions(a)}</div>`).join('')}</details>`:''}
    ${t.rewards[t.weekly?dayOffset(day,-weekday(day)):day]?' <div class="row"><button data-tab="past" class="soft">查看奖励 →</button></div>':''}
    ${done.length?mark(t,day,done.at(-1)):''}
    ${done.length>1?`<details><summary>其他打卡</summary>${done.slice(0,-1).map(a=>mark(t,day,a)).join('')}</details>`:''}
    </article>`;
}
function planCard(t){
  const mine=t.author===state.me;
  const pending=t.state==='pending';
  const orig=state.tasks.find(p=>p.id===t.base);
  return `<article><small>${esc(state.names[t.author])} 提出 · ${esc(state.names[t.who])} 执行</small>
    <h3>${pending&&orig?(t.retire?'明天起结束 ':'明天起调整「'+esc(orig.title)+'」为 '):''}${esc(t.title)}</h3>
    <p>${t.days.length===7?'每天':'周'+t.days.map(d=>week[d]).join('、')} · ${t.time}${t.every?' 到 '+t.until+'，每 '+t.every+' 分钟'+(t.lunch?'，12–13 点休息':''):''}</p>
    <small>本人打卡，伙伴可确认<br>${t.weekly?'每周完成 '+t.weekly+' 天':'当天全做完后'} · ${esc(t.reward)||'互相鼓励'}<br>没做完 · ${esc(t.missed)}</small>
    <div class="row">${pending?(mine?'等伙伴同意':button('同意','accept',t,'','','primary'))+button(mine?'撤回':'先不接受','decline',t):
      t.stop?'今天结束':t.start>state.day?'明天开始':button('商量调整','edit',t)+button('提议结束','retire',t)}</div></article>`;
}
function rewards(){
  return state.tasks.flatMap(t=>Object.entries(t.rewards).reverse().map(([day,v])=>
    `<article><small>${day}${t.weekly?' 当周':''} · ${esc(state.names[t.who])} · ${esc(t.title)}</small>
    <h3>🎁 ${esc(t.reward)}</h3>${v.length===2?'双方已确认兑现':v.includes(state.me)?'等待伙伴确认':button('我确认已兑现','reward',t,day,'','soft')}</article>`)).join('');
}
function localSummary(){
  const lines=[];
  for(const t of state.tasks.filter(t=>t.state==='active'&&t.who===state.me)){
    let scheduled=0,done=0,makeup=0;
    for(let i=0;i<7;i++){
      const day=dayOffset(state.day,-i);
      for(const at of times(t,day)){
        const r=t.records[day]?.[at];
        if(!i&&at>state.clock&&!r)continue;
        scheduled++;
        if(r)done++;
        if(r?.madeUp)makeup++;
      }
    }
    if(!scheduled)continue;
    const advice=scheduled-done>=3?'如果时间不合适，可以一起商量改期。':
      done===scheduled?'每一次都做到了！':'按自己的节奏继续。';
    lines.push(`<p><b>${esc(t.title)}</b> · ${done} / ${scheduled} 次${makeup?'，含补做 '+makeup+' 次':''}<small>${advice}</small></p>`);
  }
  return lines.length?`<details class="box"><summary>我的七天小结 · 本地统计</summary>${lines.join('')}<small>统计已到时间或已提前完成的任务，不改变约定。</small></details>`:'';
}
function history(){
  const rows=[];
  let count=[0,0];
  for(const t of state.tasks)for(const [day,recs] of Object.entries(t.records)){
    if(day>=dayOffset(state.day,-6))count[t.who]+=Object.keys(recs).length;
    rows.push([day,`<article><small>${day}${t.weekly?' 当周':''} · ${esc(state.names[t.who])}</small><h3>${esc(t.title)}</h3>
      ${Object.keys(recs).sort().map(a=>mark(t,day,a)).join('')}</article>`]);
  }
  return `<h2>近七天</h2><p>${count.map((n,i)=>esc(state.names[i])+' 记录了 '+n+' 次').join('　·　')}</p>
    ${localSummary()}<div class="grid"><section><h2>打卡记录</h2>${rows.sort((a,b)=>b[0].localeCompare(a[0])).map(r=>r[1]).join('')||'等你们的第一次打卡'}</section>
    <section><h2>奖励记录</h2>${rewards()||'目前没有奖励'}</section></div>`;
}
function render(){
  const photo=+$('#body').dataset.photo;
  if(photo&&dlg.open&&!state.tasks?.some(t=>Object.values(t.records).some(day=>Object.values(day).some(r=>r.photo===photo))))dlg.close();
  const s=state, paired=!s.guest&&s.names[1];
  $('#account').hidden=s.guest;
  $('nav').hidden=!paired;
  let html, heading='一起，把小事坚持下去', sub='两个人的私密空间。互相约定，也互相鼓励。';
  if(s.guest){
    if(dlg.open)dlg.close();
    html=welcome();
    $('#foot').textContent='只用昵称，不要填写真实姓名、学校或联系方式。';
  }else{
    $('#foot').textContent=s.zone+' · '+s.clock+' 已同步 · 仅打开页面时提醒';
    heading=esc(s.names[s.me])+'，你好！';
    sub='邀请一个你信任的人，一起开始。';
    if(!paired){
      html='<article class="row"><button class="primary" id="pair">邀请伙伴</button> 伙伴在另一台设备或独立浏览器里输入连接码。</article>';
    }else{
      const pending=s.tasks.filter(t=>t.state==='pending');
      const active=s.tasks.filter(t=>t.state==='active'&&!(t.stop<=s.day));
      const due=[];
      for(const t of active.filter(t=>t.who===s.me)){
        const at=times(t,s.day).filter(a=>a<=s.clock&&!t.records[s.day]?.[a]).at(-1);
        if(at&&!snoozed(t,at))due.push({t,at,nudged:t.nudge?.day===s.day&&t.nudge.at===at});
      }
      due.sort((a,b)=>Number(b.nudged)-Number(a.nudged)||b.at.localeCompare(a.at));
      const key=due.map(x=>[x.t.id,s.day,x.at,x.nudged,x.t.snooze?.until].join('-')).join();
      if(key&&key!==notified&&!dlg.open&&!document.hidden){
        tell((due[0].nudged?'伙伴提醒你 · ':'到时间啦 · ')+due[0].t.title);
        notified=key;
      }
      sub=due.length?'现在可以做 · '+esc(due[0].t.title):'和 '+esc(s.names[1-s.me])+' 一起，慢慢来。';
      document.querySelectorAll('[data-tab]').forEach(b=>{
        b.classList.toggle('active',b.dataset.tab===tab);
        if(b.dataset.tab==='plans')b.textContent='约定'+(pending.length?' '+pending.length:'');
      });
      if(tab==='plans')html=`<div class="grid"><section><h2>等确认</h2>${pending.map(planCard).join('')||'没有待确认的约定'}</section>
        <section><h2>已同意</h2>${active.map(planCard).join('')||'从一个小约定开始吧'}</section></div>`;
      else if(tab==='past')html=history();
      else html=(pending.length?'<button class="soft" data-tab="plans">有 '+pending.length+' 份约定等确认 →</button>':'')+
        '<div class="grid">'+[s.me,1-s.me].map(i=>{
          const tasks=active.filter(t=>t.who===i);
          const past=s.tasks.filter(t=>t.who===i).map(t=>daily(t,dayOffset(s.day,-1))).join('');
          return `<section><h2>${i===s.me?'我的任务':esc(s.names[i])+'的任务'}</h2>
            ${tasks.map(t=>daily(t,s.day)).join('')||'<article>今天还没有任务</article>'}
            ${past?'<h3>昨天没做完的</h3>'+past:''}</section>`;
        }).join('')+'</div>';
    }
  }
  $('#intro').innerHTML=`<small>${s.guest?'TWIN PACT　/　我们的约定':s.day+'　星期'+week[weekday(s.day)]}</small><h1>${heading}</h1><p>${sub}</p>`;
  if(lastView!==html){$('#view').innerHTML=html;lastView=html}
}
function draft(raw){
  const text=raw.normalize('NFKC').replace(/半小时/g,'30分钟')
    .replace(/[一二两三四五六七八九十]+(?=点|小时|分钟)/g,v=>{
      const n=x=>'零一二三四五六七八九'.indexOf(x.replace('两','二'));
      const [a,b]=v.split('十');
      return v.includes('十')?(a?n(a):1)*10+(b?n(b):0):n(v);
    });
  const matches=[...text.matchAll(/(下午|晚上|上午|早上)?\s*(\d{1,2})(?:点(半)?|:(\d\d))/g)];
  const [match,end]=matches;
  function parsed(m){
    const hour=Number(m[2])+(Number(m[2])<12&&/下午|晚上/.test(m[1])?12:0);
    return clock(hour*60+(m[3]?30:Number(m[4]||0)));
  }
  const repeat=text.match(/每(?:隔)?\s*(\d+)\s*(分钟|小时)/);
  const every=repeat?Number(repeat[1])*(repeat[2]==='小时'?60:1):0;
  const exercise=/走|站|活动/.test(text);
  const time=match?parsed(match):exercise||every?'09:00':'19:00';
  const lunch=/午休|中午休息/.test(text);
  const title=text.replace(/工作日|每天|周末|每周[一二三四五六日、]+|午休|中午休息/g,'')
    .replace(match?.[0]||'','').replace(end?.[0]||'','').replace(repeat?.[0]||'','')
    .replace(/^(请|提醒|让|我想|我要|我|伙伴|对方|爸爸|女儿|到|至|，|、|,|\s)+/,'').replace(/[，,、]+$/,'');
  const days=/工作日/.test(text)?[0,1,2,3,4]:/周末/.test(text)?[5,6]:[...week].map((w,i)=>text.match(/每周([一二三四五六日、]+)/)?.[1].includes(w)?i:-1).filter(i=>i>=0);
  return {title:title||raw,time,every,lunch,days:days.length?days:[0,1,2,3,4,5,6],until:end?parsed(end):'18:00'};
}
function editor(t){
  const me=state.me;
  const d=t||{who:me,title:'',time:'19:00',days:[0,1,2,3,4,5,6]};
  modal(`<h2>${t?'商量调整':'新的约定'}</h2>
    <form id="plan"><input type="hidden" name="base" value="${t?.id||0}">
    <div class="box"><small>本地助手 · 默认规则解析。可跳过，直接填写。</small>
    <input id="phrase" aria-label="一句话安排" maxlength="48" placeholder="例如 每天晚上7点读英语15分钟">
    <div class="row"><button type="button" id="parse" class="soft">用本地规则</button><button type="button" id="walk">工作日走一走</button><button type="button" id="ai" hidden>同意发送这句话，请模型起草</button></div><small id="availability"></small>
    <small id="hint"></small></div>
    <label>谁来做<select name="who" ${t?'disabled':''}>${[me,1-me].map(i=>`<option value="${i}" ${i===d.who?'selected':''}>${esc(state.names[i])}${i===me?'（我）':''}</option>`).join('')}</select></label>
    <label>做什么<input required maxlength="48" name="title" value="${esc(d.title)}" placeholder="练琴 20 分钟"></label>
    每周哪几天<div class="days">${[...week].map((w,i)=>`<label><input type="checkbox" name="day" value="${i}" ${d.days.includes(i)?'checked':''}><span>${w}</span></label>`).join('')}</div>
    <div class="row"><label>提醒时间<input required name="time" type="time" value="${d.time}"></label>
    <label>间隔（分钟）<input name="every" type="number" min="0" max="240" required value="${d.every||0}"></label></div>
    <small>0 表示每天一次，重复可填 15–240。按 ${esc(state.zone)}，仅网页打开时提醒。</small>
    <label id="break" ${d.every?'':'hidden'}><input type="checkbox" name="lunch" ${d.lunch?'checked':''}> 12:00–13:00 午休，不安排任务</label>
    <label id="end" ${d.every?'':'hidden'}>最晚提醒<input name="until" type="time" value="${d.until||'18:00'}"></label>
    <label>奖励（可选）<input name="reward" maxlength="64" value="${esc(d.reward)}" placeholder="默认互相鼓励"></label>
    <label id="rewardRule" ${d.reward?'':'hidden'}>什么时候可以领奖
      <select name="weekly"><option value="0">当天全部完成</option>
      ${[1,2,3,4,5,6,7].map(i=>`<option value="${i}" ${d.weekly===i?'selected':''}>每周完成 ${i} 天（周一至周日）</option>`).join('')}</select>
      <small>每天做完全部时段算一天。周奖励按每份约定单独计算，每周最多一次。变更后新约定重新累计，已经获得的保留。</small>
    </label>
    <label>没做完怎么办（可选）<input name="missed" maxlength="64" value="${esc(d.missed)}" placeholder="一起商量，可以补做或调整"></label>
    <p class="muted">本人打卡，伙伴可确认。双方同意后${t?'次日':'当天'}生效。请先核对所有安排。</p>
    <button class="primary">发给伙伴确认</button></form>`);
  const f=$('#plan').elements;
  f.reward.oninput=()=>$('#rewardRule').hidden=!f.reward.value.trim();
  f.every.oninput=()=>$('#break').hidden=$('#end').hidden=!+f.every.value;
  $('#walk').onclick=()=>{$('#phrase').value='工作日每隔一小时走一走';$('#parse').click()};
  const fill=result=>{
    delete $('#plan').dataset.requestId;
    for(const key of ['title','time','every','until'])f[key].value=result[key];
    if('lunch' in result)f.lunch.checked=result.lunch;
    for(const box of f.day)box.checked=result.days.includes(+box.value);
    f.every.oninput();
    $('#hint').textContent='本地规则草稿 · 请检查日期、时间和执行人。';
  };
  const ai=$('#ai'), info=$('#availability'), phrase=$('#phrase');
  const target=state.model;
  ai.hidden=!target;
  info.textContent=target?
    '接收方：服务器本机 127.0.0.1:'+target.port+' · '+target.name+
    '。点击发送仅提交上面一句话及固定安排指令，不附带打卡、昵称或其他表单。服务可能留存输入，请勿填写儿童或个人信息。':
    'AI 模型未启用，可用本地规则或手填。';
  if(target)info.after(ai);
  $('#parse').onclick=()=>{
    if(!phrase.value.trim())return tell('先写一句想做的事吧');
    const text=phrase.value.trim();
    const other=state.names[1-me];
    if(!t&&[other,'对方','伙伴'].some(n=>text.startsWith(n)))f.who.value=1-me;
    const result=draft(text);
    if(text.startsWith(other)&&result.title.startsWith(other)&&result.title!==other)
      result.title=result.title.slice(other.length).trim();
    fill(result);
  };
  ai.onclick=async()=>{
    if(!phrase.value.trim())return tell('先写一句想做的事吧');
    const before=JSON.stringify([...new FormData($('#plan'))]);
    const raw=phrase.value;
    ai.disabled=true;
    try{
      const result=await request('suggest',{phrase:raw,consent:true,target});
      if(!ai.isConnected||!dlg.open)return;
      if(!result){
        $('#hint').textContent='未生成模型草稿，仍可用本地规则或手填。';
      }else if(raw===phrase.value&&before===JSON.stringify([...new FormData($('#plan'))])){
        fill(result.draft);
        $('#hint').textContent='AI 模型草稿 · 尚未发送给伙伴，请检查每一项。';
      }
    }finally{ai.disabled=false}
  };
}
function devices(){
  modal(`<h2>我的设备</h2><p>当前身份 · ${esc(state.names[state.me])}</p>
    <p>在另一台设备输入此码将获得你的全部权限。只给自己使用。</p>
    <button id="link">生成我的设备码</button>
    <h3>提醒设置</h3>
    <p class="muted">前台自动提醒。导出今天起七天的个人日历（无任务名称），导入系统日历后由系统管理。调整后须清理旧事件再导入。请留意日历账户同步范围。</p>
    <button id="calendar">导出七天提醒</button>
    <div class="row"><button id="revoke">退出我的其他设备</button><button id="logout">退出本机</button></div>
    <small>没有密码找回。退出最后一台设备后将失去访问权限。</small>`);
}
async function invite(kind){
  const r=await request('invite',{kind});
  if(!r)return;
  modal(`<h2>${kind==='partner'?'伙伴邀请码':'仅自己使用的设备码'}</h2><div id="code">${r.code}</div>
    <p>10 分钟内有效，只能使用一次。请当面输入，不要公开分享。</p>`);
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');
  if(!b)return;
  if(b.dataset.tab){tab=b.dataset.tab;render();return}
  if(b.id==='account')return devices();
  if(b.id==='pair')return invite('partner');
  if(b.id==='calendar')return exportWeek();
  if(b.id==='link')return invite('device');
  if(b.id==='add')return editor();
  if(['logout','revoke'].includes(b.id)&&confirm('确认'+b.textContent+'？')){
    if(await request(b.id)){dlg.close();tab='today';render()}
    return;
  }
  const {op,id,day,at}=b.dataset;
  if(!op)return;
  const t=state.tasks.find(x=>x.id===+id);
  if(op==='edit')return editor(t);
  if(op==='retire'){
    if(confirm('发给伙伴确认，明天起结束这份约定？'))await request('propose',{...t,base:+id,retire:true,records:undefined,rewards:undefined});
    return;
  }
  if(op==='clip')return clipForm(t,day,at);
  if(op==='photo'){
    const tag=t.records[day][at].kind;
    const label=tag?(tag==='video'?'视频':'语音'):'图片';
    const res=await request('photo',{id:+id,day,at});
    if(res&&state.tasks?.find(x=>x.id===+id)?.records[day]?.[at]?.photo){
      modal(`<h2>伙伴间分享</h2><p>${esc(t.title)} · ${day} ${at}</p>
        ${tag?`<${tag} class="evidence" controls playsinline src="data:${tag}/mp4;base64,${res.clip}"></${tag}>`:`<img class="evidence" alt="打卡附件" src="data:image/jpeg;base64,${res.jpeg}">`}
        <small>本人主动分享，未经系统验证。</small>
        ${state.me===t.who?button(tag?'删除'+label:'删除这张图片','removePhoto',t,day,at):''}`);
      $('#body').dataset.photo=t.records[day][at].photo;
    }
    return;
  }
  if(op==='removeNote'&&!confirm('删除分享的文字？打卡与奖励会保留。'))return;
  if(op==='removePhoto'){
    if(confirm('双方都将无法再查看这份附件，打卡记录保留。确认删除？')&&
       await request(op,{id:+id,day,at})){dlg.close();tell('附件已删除')}
    return;
  }
  if(op==='note'){
    modal(`<h2>分享打卡</h2><p>${esc(t.title)} · ${at}</p><form id="note">
      <input name="id" type="hidden" value="${id}"><input name="day" type="hidden" value="${day}"><input name="at" type="hidden" value="${at}">
      <label>给伙伴写一句（可选）<textarea name="note" maxlength="120" placeholder="今天有什么收获？"></textarea></label>${state.images?`<small>可选一张 JPEG / PNG，最多 3 MiB、1600 万像素。不要拍人脸、校名、位置。图片会去除元数据，不交给模型。</small>
      <label>选择图片<input id="pick" type="file" accept="image/png,image/jpeg"></label>
      <div id="preview"></div>`:'<p class="muted">图片功能已关闭，服务器缺少 Pillow 或图片编解码支持。仍可文字打卡。</p>'}
      <button class="primary" id="submitNote">完成打卡</button></form>`);
    if(state.images)bindPicture(t);
    return;
  }
  if(await request(op,{id:+id,day,at,requestId:op==='done'?ref():undefined}))tell(op==='done'?'已记录，做得好！':'已同步');
});
document.addEventListener('input',e=>{
  if(e.target.form)delete e.target.form.dataset.requestId;
});
document.addEventListener('submit',async e=>{
  e.preventDefault();
  const form=e.target, f=form.elements, data=Object.fromEntries(new FormData(form));
  let op=form.getAttribute('id');
  if(op==='plan'){
    op='propose';
    Object.assign(data,{weekly:+data.weekly,lunch:f.lunch.checked,base:+data.base,days:[...f.day].filter(b=>b.checked).map(b=>+b.value),who:+f.who.value,every:+data.every});
  }
  if(op==='clipForm'){
    if(!form.encoded||!$('#agreeClip').checked)return tell('请先确认分享');
    op='done';
    Object.assign(data,{id:+data.id,kind:form.kind,clip:form.encoded,share:true});
  }
  if(op==='note'){
    op='done';data.id=+data.id;
    if($('#pick')?.files.length){
      if(!form.picture||!$('#share')?.checked)return tell('请预览并确认分享');
      data.image=form.picture;
      data.share=true;
    }
  }
  if(op==='done'||op==='propose'){
    data.requestId=form.dataset.requestId||ref();
    form.dataset.requestId=data.requestId;
  }
  e.submitter?.setAttribute('disabled','');
  const submit=e.submitter, caption=submit?.textContent;
  if(submit)submit.textContent='正在保存…';
  const res=await request(op,data);
  if(submit)submit.textContent=caption;
  e.submitter?.removeAttribute('disabled');
  if(!res)return;
  if(!form.isConnected&&['done','propose'].includes(op))return;
  dlg.close();
  if(op==='propose'){tab='plans';render();tell('已发给伙伴')}
  if(op==='done')tell('已记录，做得好！');
});
request('status');
setInterval(()=>{if(!document.hidden)request('status')},4000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)request('status')});


dlg.addEventListener('close',()=>{
  if(!dlg.open)$('#body').replaceChildren();
});
async function previewFile(file){
  if(file.size>3*1024*1024)throw Error('图片超过 3 MiB');
  const bytes=new Uint8Array(await file.slice(0,8).arrayBuffer());
  const png=[137,80,78,71,13,10,26,10];
  if(!(file.type==='image/png'&&png.every((v,i)=>bytes[i]===v))&&
     !(file.type==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255))
    throw Error('请选择 JPEG 或 PNG');
  const img=new Image(), url=URL.createObjectURL(file);
  try{
    img.src=url;
    await img.decode();
    const w=img.naturalWidth,h=img.naturalHeight;
    if(w*h>16000000||Math.max(w,h)>8192)throw Error('图片像素过大，请缩小后再试');
    const scale=Math.min(1,1440/Math.max(w,h));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(w*scale));
    canvas.height=Math.max(1,Math.round(h*scale));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const result=canvas.toDataURL('image/jpeg',.85);
    if(!result.startsWith('data:image/jpeg;base64,'))throw Error('无法转换图片');
    return result;
  }finally{URL.revokeObjectURL(url)}
}
function bindPicture(t){
  const pick=$('#pick'), preview=$('#preview'), form=$('#note'), submit=$('#submitNote');
  const partner=esc(state.names[1-t.who]);
  let version=0;
  const reset=()=>{
    version++;
    pick.value='';
    form.picture=null;
    delete form.dataset.requestId;
    preview.replaceChildren();
    submit.disabled=false;
    submit.textContent='完成打卡';
  };
  pick.onchange=async()=>{
    const id=++version, file=pick.files[0];
    if(!file)return reset();
    form.picture=null;
    submit.disabled=true;
    preview.innerHTML='<button type="button">移除图片</button><small>正在本机处理…</small>';
    preview.querySelector('button').onclick=reset;
    try{
      const result=await previewFile(file);
      if(id!==version||!form.isConnected)return;
      form.picture=result.split(',')[1];
      preview.innerHTML=`<img alt="本机预览" class="evidence" src="${result}">
        <button type="button">移除图片</button>
        <label><input id="share" type="checkbox" required> 我确认将预览图保存到本应用服务器，与 ${partner} 分享。仅我们两人的已连接设备可查看。由我删除，打卡仍保留。</label>`;
      preview.querySelector('button').onclick=reset;
      submit.textContent='分享图片并完成打卡';
      $('#share').onchange=()=>submit.disabled=!$('#share').checked;
    }catch(err){
      if(id!==version)return;
      reset();
      preview.textContent=err.name==='Error'?err.message:'无法预览，请更换图片';
    }
  };
}

function clipForm(t,day,at){
  modal(`<h2>分享一小段</h2><p>${esc(t.title)} · ${at}</p>
    <form id="clipForm">
    <input type="hidden" name="id" value="${t.id}"><input type="hidden" name="day" value="${day}">
    <input type="hidden" name="at" value="${at}">
    <label>选择视频或语音文件<input id="clipPick" type="file" accept="video/mp4,audio/wav,audio/x-wav,audio/mp4,.m4a"></label>
    <small>限 30 秒、8 MiB。MP4（H.264）、M4A（AAC）或 WAV（16 位）。请避开人脸、姓名和位置。</small>
    <div id="player"></div>
    <label>写一句（可选）<input name="note" maxlength="120"></label>
    <small>原文件连同可能含有的位置等元数据会发送至本应用服务器。仅保存转码后的画面和声音，不交给模型。上传者可删除。</small>
    <label class="check"><input id="agreeClip" type="checkbox" required>我确认分享给 ${esc(state.names[1-t.who])} 和我的已连接设备</label>
    <button class="primary" id="sendClip" disabled>分享片段并完成打卡</button></form>`);
  const form=$('#clipForm'), input=$('#clipPick'), container=$('#player');
  const agree=$('#agreeClip'), send=$('#sendClip');
  let version=0;
  function ready(){send.disabled=!form.encoded||!agree.checked}
  agree.onchange=ready;
  input.onchange=async()=>{
    const file=input.files[0], seq=++version;
    agree.checked=false;
    form.encoded=null;ready();
    container.replaceChildren();
    if(!file)return;
    if(file.size>8388608||!file.size){container.textContent='请选择 8 MiB 以内的片段';return}
    const kind=file.type.startsWith('video/')?'video':'audio';
    const media=document.createElement(kind);
    media.className='evidence';
    media.controls=true;media.playsInline=true;media.preload='metadata';
    container.append(media);
    try{
      const value=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=reject;
        reader.readAsDataURL(file);
      });
      if(seq!==version)return;
      await new Promise((resolve,reject)=>{
        media.onloadedmetadata=resolve;
        media.onerror=reject;
        media.src=value;
      });
      if(seq!==version)return;
      if(!Number.isFinite(media.duration)||media.duration>30){
        container.textContent='请选 30 秒以内的片段';return;
      }
      form.kind=kind;
      form.encoded=value.split(',')[1];ready();
    }catch{
      if(seq===version)container.textContent='此文件无法预览，请改用其他文件或文字。';
    }
  };
}

async function exportWeek(){
  const result=await request('calendar');
  if(!result)return;
  if(!result.count)return tell('未来七天暂无待提醒任务');
  const url=URL.createObjectURL(new Blob([result.ics],{type:'text/calendar;charset=utf-8'}));
  const a=document.createElement('a');
  a.download='TwinPact.ics';a.href=url;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
  tell('已生成 '+result.count+' 条日历提醒，请自行导入');
}
