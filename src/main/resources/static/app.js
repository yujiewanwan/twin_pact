'use strict';
const $ = s => document.querySelector(s);
const dlg = $('dialog');
const week = '一二三四五六日';
const esc = v => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dayOffset = (day,n) => new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const weekday = day => (new Date(day).getUTCDay()+6)%7;
const minutes = t => Number(t.slice(0,2))*60+Number(t.slice(3));
const clock = n => [Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
let state, tab='today', serial=0, timer, lastView='';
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
  const title=$('#body h2');
  if(title)title.id='modalTitle';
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
async function request(op, fields={}, onFailure=null){
  const status=op==='status', auxiliary=['photo','suggest','advise','calendar','chat','transcribe'].includes(op);
  const write=!status&&!auxiliary;
  if(status&&(polling||writing))return null;
  if(write&&writing){tell('正在保存上一项，请稍候');return null}
  if(status)polling=true;
  if(write){writing=true;generation++}
  const batch=generation;
  const scope=state?.scope;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),fields.clip?45000:op==="transcribe"?32000:15000);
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
      dlg.close();tab='today';lastView='';
    }
    if(scope===next.scope && (state?.revision||0)>(next.revision||0))return null;
    // Apply each successful write before the caller is allowed to report success.
    state=next;
    render();
    syncStatus('');
    return next;
  }catch(e){
    if(status&&batch!==generation)return null;
    const msg=e.name==='AbortError'?'本机等待超时':e.name==='Error'?e.message:'连接中断，请检查网络并重试';
    if(onFailure)onFailure(msg);
    else if(op!=='chat'&&(!status||$('#sync').hidden))tell(msg);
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
// Personal suggestions stay in this browser unless the user explicitly sends
// the exact numeric snapshot shown below. Never let a late response edit a form.
function recipient(target){
  return target.provider==='openai'?'OpenAI 官方 API（api.openai.com，可能产生费用）':'服务器本机 127.0.0.1:'+target.port;
}
function modelChoice(el,mode,metrics,meaning,apply){
  const target=state.model;
  if(!target||!state.canAdvise||!metrics.length){
    el.textContent=metrics.length?'AI 建议未启用，以上为本地规则。':'';
    return;
  }
  const stamp=[state.scope,state.day,state.revision].join('/');
  el.innerHTML=`<details><summary>${mode==='habit'?'可选 · AI 分析习惯':mode==='week'?'可选 · AI 选编周报':'可选 · 请 AI 帮我选'}</summary>
    <small>接收方为${esc(recipient(target))} · ${esc(target.name)}。仅发送以下数字、固定指令和模型参数，每行依次为${meaning}。不含昵称、任务名、附件和原始记录。服务可能留存输入，请勿发送真实儿童资料。</small>
    <code>${esc(JSON.stringify(metrics))}</code>
    <button class="soft" type="button">同意发送这组数字</button></details><div role="status"></div>`;
  const send=el.querySelector('button'),out=el.querySelector('[role=status]');
  send.onclick=async()=>{
    const fresh=()=>stamp===[state.scope,state.day,state.revision].join('/');
    if(!fresh()){out.textContent='记录已变化，请重新打开再试。';return}
    send.disabled=true;
    out.textContent='正在选择…';
    const res=await request('advise',{mode,metrics,target,consent:true});
    if(!send.isConnected||!dlg.open)return;
    send.disabled=false;
    if(!fresh()){out.textContent='记录已变化，请重新打开再试。';return}
    if(!res){out.textContent='AI 暂不可用，仍可使用上方本地建议或手动选择。';return}
    out.textContent='';
    apply(res,out);
  };
}
let reminderScope='',prefs,shown=new Set();
function preferences(){
  const key=state.scope||'demo'+state.me;
  if(reminderScope!==key){
    reminderScope=key;
    prefs={mode:'0',quiet:false,from:'21:00',to:'07:00'};
    shown=new Set();
    try{
      if(state.scope){
        const saved=JSON.parse(localStorage.getItem('reminders-'+key));
        if(saved&&['smart','0','5','10','off'].includes(saved.mode))prefs=saved;
        shown=new Set(JSON.parse(sessionStorage.getItem('shown-'+key))||[]);
      }
    }catch{}
  }
  return prefs;
}
function notifyDue(s){
  if(dlg.open||document.hidden||!$('#msg').hidden)return;
  const alerts=Insights.alerts(s,preferences(),times,practice&&practice.end&&remaining()>0)
    .filter(a=>!shown.has(s.day+'/'+a.key));
  if(!alerts.length)return;
  const {t,at,nudge,early}=alerts[0];
  tell((early?'准备一下 · '+at+' ':nudge?'伙伴提醒你 · ':'到时间啦 · ')+t.title+
    (alerts.length>1?' 等 '+alerts.length+' 项':''));
  shown=new Set([...shown].filter(k=>k.startsWith(s.day+'/')));
  for(const a of alerts)shown.add(s.day+'/'+a.key);
  try{if(s.scope)sessionStorage.setItem('shown-'+reminderScope,JSON.stringify([...shown]))}catch{}
}
function rhythmText(p){
  if(p.n<3)return '近 14 天同日记录不足 3 次，先按约定时间提醒。';
  return '近 14 天有 '+p.n+' 次同日记录，打卡时间中位数与约定相比'+
    (p.delay<0?'早 '+(-p.delay)+' 分钟':p.delay>0?'晚 '+p.delay+' 分钟':'一致')+
    '。'+(p.lead?'可提前 '+p.lead+' 分钟准备。':'建议准时提醒。');
}
function reminderSettings(){
  const p=preferences();
  const rows=state.tasks.filter(t=>t.who===state.me&&t.state==='active'&&(!t.stop||t.stop>state.day))
    .map(t=>({t,r:Insights.rhythm(state,t)}));
  modal(`<h2>我的提醒</h2><p>只调整这台设备的前台提示，约定时间和日历文件不变。专注计时中暂停弹出，同一批提醒合并。</p>
    <label>提醒方式<select id="lead"><option value="0">准时</option><option value="smart">按每项习惯提前 0、5 或 10 分钟</option>
    <option value="5">提前 5 分钟</option><option value="10">提前 10 分钟</option><option value="off">关闭弹出提醒</option></select></label>
    <small>提前准备后，到点仍会提示未完成项。仅当日有效。</small>
    <label class="check"><input type="checkbox" id="quiet" ${p.quiet?'checked':''}> 开启免打扰 · ${esc(state.zone)}</label>
    <div class="row"><label>从<input type="time" id="from" value="${esc(p.from)}"></label><label>到<input type="time" id="to" value="${esc(p.to)}"></label></div>
    <small>免打扰也会静音伙伴提醒。结束后只提示仍待完成的任务。</small>
    <button id="savePrefs" class="primary">保存本机提醒</button>
    <h3>本地建议</h3>${rows.map(({t,r})=>`<p>${esc(t.title)}<small>${rhythmText(r)}</small></p>`).join('')||'先定一个小约定吧。'}
    <small>只参考打卡时刻，不能判断练习是否准时。</small><div class="assistant" id="remindAI"></div>`);
  $('#lead').value=p.mode;
  $('#savePrefs').onclick=()=>{
    const from=$('#from').value,to=$('#to').value,quiet=$('#quiet').checked;
    if(!from||!to||(quiet&&from===to))return tell('请填写两个不同的时间');
    prefs={mode:$('#lead').value,quiet,from,to};
    dlg.close();
    try{
      if(state.scope)localStorage.setItem('reminders-'+reminderScope,JSON.stringify(prefs));
      tell(state.scope?'本机提醒已保存':'演示提醒已更新');
    }catch{tell('浏览器禁止存储，仅本页生效')}
  };
  const eligible=rows.filter(x=>x.r.n>=3).slice(0,12);
  modelChoice($('#remindAI'),'remind',eligible.map(({r})=>[r.n,r.delay,r.lead]),
    '同日记录数、相对分钟中位差、建议提前分钟数',({choice,action},out)=>{
      out.textContent='AI 参考「'+eligible[choice].t.title+'」建议选择'+['准时','提前 5 分钟','按每项习惯提前'][action]+'。请在上方选择并保存。';
    });
}
function patternText(t){
  const parts=Insights.patterns(state,t,times);
  if(!parts)return '';
  const [a,b]=parts;
  const gap=a.done/a.total-b.done/b.total;
  return '<small class="pattern">近 14 天 · '+parts.map(x=>x.label+' '+x.done+'/'+x.total+' 次').join('，')+
    (gap>=0.2?'。'+a.label+'记录比例较高，调整时可以参考。':'。')+'</small>';
}
function weekly(previous=false){
  const r=Insights.report(state,previous,times);
  const before=r.before;
  const suggest=row=>row.done===row.total?'保持现在的节奏。':row.makeup?'补做也算数，可以一起商量更方便的时间。':'下次可以先做一小步。';
  const ratio=week=>week.total?week.done+' / '+week.total+' 次':'还没有到期任务';
  const trend=before.total&&r.total?'前一周同期 '+ratio(before)+'，'+
    (r.done*before.total===before.done*r.total?'完成比例持平。':'完成比例'+(r.done*before.total>before.done*r.total?'上升。':'下降，可一起看看时间是否合适。')):'暂时没有足够的同期记录。';
  modal(`<h2>我的周报</h2>
    <div class="row"><button id="current" class="${previous?'':'soft'}">本周</button><button id="previous" class="${previous?'soft':''}">上周</button></div>
    <section class="report"><small>本地统计 · ${r.start} 至 ${r.end}</small>
    <h3>${r.days?'有 '+r.days+' 天留下了自己的记录':'从一件小事开始'}</h3>
    <p>${r.total?'已完成 '+ratio(r)+'，其中补做 '+r.makeup+' 次。':'还没有到期的任务。'}${trend}</p>
    <p>收到 ${r.cheers} 次鼓励 · 两人都有打卡的日子 ${r.shared} 天 · 陪伴 ${r.met} 次</p></section>
    <small>按约定日计入，含提前完成和补做，排除今天还没到点且未完成的时段。本周对比上周相同星期和时刻。</small>
    <div class="assistant" id="weekAI"></div>
    <h3>我的习惯</h3><div id="habitAI" class="assistant"></div>${r.rows.map(row=>`<section class="habit"><b>${esc(row.t.title)}</b>
      <progress aria-label="记录进度" max="${row.total}" value="${row.done}"></progress>
      <small>${row.done} / ${row.total} 次 · 补做 ${row.makeup} 次${row.prior==null?'':' · 前一周同期 '+row.prior+' / '+row.priorTotal+' 次'}</small>
      <p>${suggest(row)}</p><small>${rhythmText(Insights.rhythm(state,row.t))}</small>${patternText(row.t)}
      ${!row.t.stop?`<button data-review="${row.t.id}" class="later">商量调整时间 →</button>`:''}</section>`).join('')||'<small>有任务记录后会显示分项建议。</small>'}
    <button id="tips" class="soft">调整本机提醒</button>`);
  $('#previous').onclick=()=>weekly(true);
  $('#current').onclick=()=>weekly(false);
  $('#tips').onclick=reminderSettings;
  for(const btn of document.querySelectorAll('[data-review]'))btn.onclick=()=>{
    const t=state.tasks.find(x=>x.id===+btn.dataset.review&&!x.stop);
    if(!t)return tell('安排有更新，请重新打开周报');
    editor(t);

  };
  const rows=r.rows.slice(0,12);
  const habits=r.rows.map(({t})=>({t,parts:Insights.patterns(state,t,times)}))
    .filter(x=>x.parts).slice(0,12);
  if(!habits.length)$('#habitAI').textContent='近 14 天内，两个时段各有至少 3 个安排日后可比较。';
  else modelChoice($('#habitAI'),'habit',habits.map(({parts})=>parts.flatMap(x=>[x.done,x.total])),
    '近 14 天两组时段各自的完成次数与计划次数（最多 12 项）',({choice,action},out)=>{
      const {t,parts:[a,b]}=habits[choice];
      const equal=a.done*b.total===b.done*a.total;
      out.textContent='AI 关注「'+t.title+'」· 近 14 天，'+a.label+' '+a.done+'/'+a.total+' 次，'+
        b.label+' '+b.done+'/'+b.total+' 次。'+(equal?'两组比例相同，可以继续观察。':
          b.label+'的记录比例较低。'+['可以再观察一周。','可以先试一小步。','可以和伙伴商量换个时间。'][action]);
    });
  modelChoice($('#weekAI'),'week',rows.map(x=>[x.total,x.done,x.makeup,x.days,x.cheers]),
    '应记次数、完成次数、补做次数、打卡天数、鼓励次数（最多 12 项）',({choice,action},out)=>{
      const row=rows[choice];
      out.textContent='AI 选编 · '+(previous?'上周':'本周')+'的「'+row.t.title+'」'+
        (row.days?'在 '+row.days+' 天里完成了 '+row.done+' 次'+(row.makeup?'，含 '+row.makeup+' 次补做':'')+'。':'还没有记录。')+
        ['给自己一点肯定，继续按自己的节奏来。','下一次可以把目标拆小，先做第一步。','和伙伴聊聊，看看哪个时间最方便。'][action];
    });
}

function welcome(){
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai';
  return `<div class="grid"><form class="box" id="create">
    <h2>发起一个约定空间</h2><small>一个人先创建，点「邀请伙伴」给对方连接码。</small>
    <label>我的昵称<input name="name" required maxlength="12" placeholder="用小名就好"></label>
    <label>两人共用的时区<input name="zone" required value="${esc(zone)}" list="zones"></label>
    <datalist id="zones">${[...new Set(['Asia/Shanghai','UTC',...Intl.supportedValuesOf?.('timeZone')||[]])].map(z=>`<option>${esc(z)}</option>`).join('')}</datalist>
    <button class="primary">创建空间</button></form>
    <form class="box" id="join"><h2>我有连接码</h2><small>伙伴邀请码要填小名。自己的设备码请留空昵称。</small>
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
const praise={effort:'我看到你一直在坚持！',share:'谢谢你把这件事分享给我！',retry:'愿意再试一次，真勇敢！'};
function mark(t,day,at){
  const rec=t.records[day]?.[at];
  if(!rec)return '';
  const other=t.who!==state.me;
  const attachment=rec.kind?(rec.kind==='video'?'视频':'语音'):'图片';
  return `<div class="row"><span class="badge good">${at} · ${rec.madeUp?'已补做':'已打卡'}</span>
    ${rec.verify?'伙伴已确认':other?button('确认打卡','verify',t,day,at):'本人记录'}
    ${rec.cheer?'👏 '+(praise[rec.phrase]||'收到鼓励'):other?button('👏 真棒','cheer',t,day,at)+button('换句鼓励','praise',t,day,at,'later'):''}</div>
    ${rec.photo?(rec.kind||state.images?button('查看'+attachment,'photo',t,day,at):'图片功能已关闭'+(other?'':button('删除这张图片','removePhoto',t,day,at))):''}
    ${rec.note?`<p>${esc(rec.note)}</p>${other?'':button('删除文字','removeNote',t,day,at)}`:''}`;
}
function snoozed(t,at){
  return t.snooze?.day===state.day&&t.snooze.at===at&&t.snooze.until>state.stamp;
}
function symbol(title){
  const motifs=[
    [/走|运动|散步|跑|活动|站立/,'mint','M13 5a2 2 0 1 0 .1 0M6 13l3-4 4-1 3 5 4 1M13 8l-2 7 4 2 2 5M11 15l-2 4-5 2'],
    [/琴|音乐|唱/,'violet','M9 17V6l11-3v12M9 9l11-3M9 17a3 2.7 0 1 1-6 0 3 2.7 0 0 1 6 0M20 15a3 2.7 0 1 1-6 0 3 2.7 0 0 1 6 0'],
    [/英语|单词|朗读/,'sky','M3 18l4-12 4 12M5 14h4M20 17v-6q-6-3-6 3.5T20 16'],
    [/读|学习|书/,'peach','M12 7Q7 4 2 6v13q5-2 10 1 5-3 10-1V6Q17 4 12 7v13'],
    [/.*/,'mint','M12 3l2.8 5.8 6.4 1-4.6 4.5 1 6.3-5.6-3-5.6 3 1-6.3-4.6-4.5 6.4-1Z']
  ];
  const [,theme,path]=motifs.find(m=>m[0].test(title));
  return `<span class="symbol ${theme}" aria-hidden="true"><svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg></span>`;
}
let practice=null;
try{practice=JSON.parse(sessionStorage.getItem('practice'))}catch{}
function remember(){
  try{
    if(practice)sessionStorage.setItem('practice',JSON.stringify(practice));
    else sessionStorage.removeItem('practice');
  }catch{}
}
function resumePractice(){
  if(!practice)return;
  const t=state.tasks?.find(x=>x.id===practice.id&&x.who===state.me);
  if(!t||state.me!==practice.me||state.scope!==practice.scope||practice.day!==state.day||
     !times(t,state.day).length||t.records[state.day]||!Number.isFinite(remaining())){
    if($('#pause'))dlg.close();
    practice=null;
    remember();
  }
}
function remaining(){
  return practice.end?Math.max(0,practice.end-Date.now()):practice.left;
}
function tick(){
  if(!practice)return;
  const secs=Math.ceil(remaining()/1000);
  const label=secs?clock(secs):'时间到';
  for(const el of document.querySelectorAll('.digits'))el.textContent=label;
  if($('#pause'))$('#pause').hidden=!secs;
}
setInterval(tick,500);
function showPractice(t){
  remember();
  if(!practice){
    const mins=Math.min(90,Math.max(1,Number(t.title.match(/(\d+)\s*分钟/)?.[1])||10));
    modal(`<h2>${esc(t.title)}</h2><p>试试专心做一小段。只在这台设备上计时，不录音，不自动打卡。</p>
      <label>计时几分钟<input type="number" min="1" max="90" id="duration" required value="${mins}"></label>
      <button id="begin" class="primary">开始计时</button>`);
    $('#begin').onclick=()=>{
      if(!$('#duration').reportValidity())return;
      if(t.records[state.day]||!state.tasks.some(x=>x.id===t.id&&times(x,state.day).length&&!x.records[state.day])){
        dlg.close();tell('任务状态已更新');return;
      }
      practice={id:t.id,me:state.me,scope:state.scope,day:state.day,end:Date.now()+60000*Number($('#duration').value)};
      showPractice(t);
    };
    return;
  }
  modal(`<h2>${esc(t.title)}</h2><div class="dial digits" role="timer"></div>
    <p>关掉窗口仍会计时。完成后回到任务，自己点「我完成了」。</p>
    <div class="row"><button id="pause" class="soft">${practice.end?'暂停':'继续'}</button>
    <button id="finish" class="primary">结束计时</button></div>`);
  $('#pause').onclick=()=>{
    if(practice.end){practice.left=remaining();practice.end=0}
    else practice.end=Date.now()+practice.left;
    showPractice(t);
  };
  $('#finish').onclick=()=>{practice=null;remember();dlg.close();render();tell('计时结束，尚未打卡')};
  tick();
}
const kinds={listen:'听我弹一段',quiz:'考考我',walk:'一起走走',help:'帮我看看',share:'听我分享'};
function inbox(t){
  const day=state.day, m=t.moments?.[day];
  if(!m||['closed','pass','met'].includes(m.status))return '';
  const own=t.who===state.me, waiting=m.status==='waiting';
  const c=(label,op,at='',cls='')=>button(label,op,t,day,at,cls);
  const choices=waiting?(own?'等伙伴回应':c('好呀，现在','respond','now','primary')+c('晚点可以','respond','later')):
    (m.votes.includes(state.me)?'等对方也确认':c('我们一起做了','met','','primary'));
  return `<section class="letter row"><div><small>${own?'我发出的邀请':esc(state.names[t.who])+' 的邀请'} · ${esc(t.title)}</small>
    <h3>${kinds[m.kind]}${waiting?'，好吗？':m.status==='now'?' · 现在可以':' · 晚点可以'}</h3></div>
    <div class="row replies">${choices}${own?c('收回邀请','withdraw','','later'):c('今天不方便','respond','pass','later')}</div></section>`;
}
function askMenu(t,day){
  const first=/琴|音乐/.test(t.title)?'listen':/英语|单词/.test(t.title)?'quiz':/走|步/.test(t.title)?'walk':'help';
  modal(`<h2>想请 ${esc(state.names[1-state.me])} 怎么陪你？</h2>
    <p>${esc(t.title)} · 选一句就发出</p>
    <div class="row">${[first,...Object.keys(kinds).filter(k=>k!==first)].map(k=>button(kinds[k],'ask',t,day,k,k===first?'primary':'')).join('')}</div>
    <p>每个任务每天可邀请一次，今天有效，可以收回。只发给伙伴，不会录音或打卡。</p>`);
}
function goalProgress(t,day){
  if(!t.reward||!t.weekly)return '';
  const monday=dayOffset(day,-weekday(day));
  if(t.rewards[monday])return '';
  let full=0;
  for(let i=0;i<=weekday(day);i++){
    const d=dayOffset(monday,i), slots=times(t,d);
    if(slots.length&&slots.every(at=>t.records[d]?.[at]))full++;
  }
  return `<small class="progressNote">本周已完成 ${full} / ${t.weekly} 天 · ${esc(t.reward)}</small>`;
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
  return `<article class="task ${due.length&&!past&&mine&&!paused?'now':''}">
    <small>${esc(state.names[t.who])} · ${t.days.length===7?"每天":"周"+t.days.map(d=>week[d]).join("、")} ${t.time}${t.every?" 起，每 "+t.every+" 分钟":""}</small>
    <div class="taskHead">${symbol(t.title)}<h3>${esc(t.title)}</h3>
    <span class="badge ${left.length?'':'good'}">${!left.length?'✓ 全部完成':past?'昨天 · 可补做':paused?'提醒已推迟':due.length?'该做啦 · '+next:next+' 提醒'}</span></div>
    ${all.length>1?`<div class="meter"><div class="segments" role="progressbar" aria-label="完成进度" aria-valuenow="${done.length}" aria-valuemin="0" aria-valuemax="${all.length}">${all.map(a=>`<i title="${a}" class="${left.includes(a)?'':'filled'}"></i>`).join('')}</div><small>${done.length} / ${all.length} 次</small></div>`:''}
    ${past?`<p>${esc(t.missed)}</p>`:''}
    ${left.length&&ready?`<div class="row actions">${actions(next)}</div>`:''}
    ${!past&&due.length?mine?
      `${nudged&&t.nudge.at===next&&!paused?'<small>伙伴给你加油，记得这次约定</small>':''}
       ${paused?'':button('10 分钟后提醒','snooze',t,day,next,'later')}`:
      `<div class="row">${nudged?'今天已提醒':button('提醒一下','nudge',t,day,next)}</div>`:''}
    ${mine&&!past&&!t.every&&!practice&&left.length?button('专注计时','practice',t,day,'','later'):''}
    ${mine&&!past&&!t.moments?.[day]?button('陪我一下','askMenu',t,day,'','later ask'):''}
    ${!past&&t.moments?.[day]?.status==='pass'?'<p>今天不方便，改天再约吧。</p>':''}
    ${!past&&t.moments?.[day]?.status==='met'?'<p class="badge good">♥ 今天一起做过了 · 打卡另记</p>':''}
    ${extra.length&&mine?`<details data-key="more-${t.id}-${day}"><summary>还有 ${extra.length} 次可补记</summary>${extra.map(a=>`<div class="row">${a}${actions(a)}</div>`).join('')}</details>`:''}
    ${!past?goalProgress(t,day):''}
    ${t.rewards[t.weekly?dayOffset(day,-weekday(day)):day]?' <div class="row"><button data-tab="past" class="soft">查看奖励 →</button></div>':''}
    ${done.length?mark(t,day,done.at(-1)):''}
    ${done.length>1?`<details data-key="marks-${t.id}-${day}"><summary>其他打卡</summary>${done.slice(0,-1).map(a=>mark(t,day,a)).join('')}</details>`:''}
    </article>`;
}
function planCard(t){
  const mine=t.author===state.me;
  const pending=t.state==='pending';
  const orig=state.tasks.find(p=>p.id===t.base);
  return `<article><small>${esc(state.names[t.author])} 提出 · ${esc(state.names[t.who])} 执行 · <b>${pending?(mine?"等对方确认":"请你确认"):t.stop?"即将结束":t.start>state.day?"待开始":"已生效"}</b></small>
    <h3>${pending&&orig?(t.retire?'明天起结束 ':'明天起调整「'+esc(orig.title)+'」为 '):''}${esc(t.title)}</h3>
    ${pending&&orig&&!t.retire?`<details class="before" open><summary>原来的安排</summary>
      <small>周${orig.days.map(d=>week[d]).join('、')} · ${orig.time}${orig.every?' 至 '+orig.until+' 每 '+orig.every+' 分钟'+(orig.lunch?'（午休除外）':''):''}<br>
      ${orig.weekly?'每周 '+orig.weekly+' 天':'当天完成'} · ${esc(orig.reward)||'系统默认 · 互相鼓励'} · ${orig.missedDefault?'系统默认 · ':''}${esc(orig.missed)}</small></details><strong>新安排</strong>`:''}
    <p>${t.days.length===7?'每天':'周'+t.days.map(d=>week[d]).join('、')} · ${t.time}${t.every?' 到 '+t.until+'，每 '+t.every+' 分钟'+(t.lunch?'，12–13 点休息':''):''}</p>
    <small>${esc(state.zone)} · 本人打卡，伙伴可确认<br>${t.weekly?'每周完成 '+t.weekly+' 天':'当天全做完后'} · ${esc(t.reward)||'系统默认 · 互相鼓励，不设额外奖励'}<br>没做完 · ${t.missedDefault?'系统默认 · ':''}${esc(t.missed)}</small>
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
  return lines.length?`<details data-key="summary" class="box"><summary>我的七天小结 · 本地统计</summary>${lines.join('')}<small>统计已到时间或已提前完成的任务，不改变约定。</small></details>`:'';
}
function weekMap(){
  const days=Array.from({length:7},(_,j)=>dayOffset(state.day,j-6));
  return `<section class="weekMap box"><div>近七天</div>${days.map(d=>`<small>${d===state.day?'今天':week[weekday(d)]}</small>`).join('')}
    ${state.names.map((name,i)=>`<strong>${esc(name)}</strong>`+days.map(d=>{
      const hit=state.tasks.some(t=>t.who===i&&Object.keys(t.records[d]||{}).length);
      return `<span role="img" aria-label="${d} ${hit?'有打卡':'无记录'}" class="${hit?'p'+i:''}">${hit?'✓':'·'}</span>`;
    }).join('')).join('')}</section>`;
}
function memories(){
  const items=state.tasks.flatMap(t=>Object.entries(t.moments||{}).filter(([,m])=>m.status==='met')
    .map(([day,m])=>[day,`<p><small>${day} · ${esc(state.names[t.who])} 的邀请</small><br>♥ ${kinds[m.kind]} · ${esc(t.title)}</p>`]));
  return items.length?`<section class="letter"><h2>一起做过的事</h2>${items.sort(([a],[b])=>b.localeCompare(a)).map(i=>i[1]).join('')}</section>`:'';
}
function history(){
  const rows=[];
  let count=[0,0];
  for(const t of state.tasks)for(const [day,recs] of Object.entries(t.records)){
    if(day>=dayOffset(state.day,-6))count[t.who]+=Object.keys(recs).length;
    rows.push([day,`<article><small>${day}${t.weekly?' 当周':''} · ${esc(state.names[t.who])}</small><h3>${esc(t.title)}</h3>
      ${Object.keys(recs).sort().map(a=>mark(t,day,a)).join('')}</article>`]);
  }
  const snapshot=Insights.report(state,false,times);
  return `<button id="weeklyReport" class="report row"><span>我的周报 →</span><small>本周已完成 ${snapshot.done} 次 · 查看习惯与建议</small></button>${weekMap()}<p>${count.map((n,i)=>esc(state.names[i])+' 记录了 '+n+' 次').join('　·　')}</p>
    ${memories()}${localSummary()}<div class="grid"><section><h2>打卡记录</h2>${rows.sort((a,b)=>b[0].localeCompare(a[0])).map(r=>r[1]).join('')||'等你们的第一次打卡'}</section>
    <section><h2>奖励记录</h2>${rewards()||'目前没有奖励'}</section></div>`;
}
function dayProgress(i){
  const tasks=state.tasks.filter(t=>t.who===i&&times(t,state.day).length);
  const complete=tasks.filter(t=>times(t,state.day).every(a=>t.records[state.day]?.[a]));
  return {all:tasks.length,done:complete.length};
}
function together(){
  const days=Array.from({length:7},(_,j)=>dayOffset(state.day,j-6));
  return days.filter(d=>[0,1].every(i=>state.tasks.some(t=>t.who===i&&Object.keys(t.records[d]||{}).length))).length;
}
function render(){
  resumePractice();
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
    heading=esc(s.names[s.me])+'，'+(s.clock<'12:00'?'早上好':s.clock<'18:00'?'下午好':'晚上好')+'！';
    sub='邀请一个你信任的人，一起开始。';
    if(!paired){
      html='<article class="row"><button class="primary" id="pair">邀请伙伴</button> 伙伴在另一台设备或独立浏览器里输入连接码。</article>';
    }else{
      const pending=s.tasks.filter(t=>t.state==='pending');
      const incoming=pending.filter(t=>t.author!==s.me).length;
      const outgoing=pending.length-incoming;
      const inboxLabel=[incoming&&('请你确认 '+incoming+' 份'),outgoing&&('等伙伴同意 '+outgoing+' 份')].filter(Boolean).join(' · ');
      const active=s.tasks.filter(t=>t.state==='active'&&!(t.stop<=s.day));
      const due=[];
      for(const t of active.filter(t=>t.who===s.me)){
        const at=times(t,s.day).filter(a=>a<=s.clock&&!t.records[s.day]?.[a]).at(-1);
        if(at&&!snoozed(t,at))due.push({t,at,nudged:t.nudge?.day===s.day&&t.nudge.at===at});
      }
      due.sort((a,b)=>Number(b.nudged)-Number(a.nudged)||b.at.localeCompare(a.at));
      notifyDue(s);
      sub=due.length?'现在可以做 · '+esc(due[0].t.title):'和 '+esc(s.names[1-s.me])+' 一起，慢慢来。';
      document.querySelectorAll('nav [data-tab]').forEach(b=>{
        b.classList.toggle('active',b.dataset.tab===tab);
        if(b.dataset.tab===tab)b.setAttribute('aria-current','page');
        else b.removeAttribute('aria-current');
        if(b.dataset.tab==='plans')b.textContent='约定'+(pending.length?' '+pending.length:'');
      });
      if(tab==='plans')html=`<div class="grid"><section><h2>等确认</h2>${pending.map(planCard).join('')||'没有待确认的约定'}</section>
        <section><h2>已同意</h2>${active.map(planCard).join('')||'从一个小约定开始吧'}</section></div>`;
      else if(tab==='past')html=history();
      else html=active.map(inbox).join('')+(pending.length?'<button class="soft" data-tab="plans">'+inboxLabel+' →</button>':'')+
        '<div class="grid">'+[s.me,1-s.me].map(i=>{
          const tasks=active.filter(t=>t.who===i);
          const past=s.tasks.filter(t=>t.who===i).map(t=>daily(t,dayOffset(s.day,-1))).join('');
          const progress=dayProgress(i);
          return `<section class="person ${i===s.me?'mine':'theirs'}">
            <div class="personHeading"><span class="portrait p${i}">${esc([...s.names[i]][0])}</span>
              <h2>${i===s.me?'我的任务':esc(s.names[i])+'的任务'}</h2>
              <small>${progress.all?'已完成 '+progress.done+' / '+progress.all+' 项':'今天休息'}</small>
            </div>
            ${tasks.map(t=>daily(t,s.day)).join('')||`<article>今天还没有任务<div class="row"><button class="soft" data-start="${i}">聊个新约定 →</button></div></article>`}
            ${past?'<h3>昨天没做完的</h3>'+past:''}</section>`;
        }).join('')+'</div>';
    }
  }
  if(paired&&tab!=='today'){
    heading=tab==='plans'?'两个人的约定':'我们的足迹';
    sub=tab==='plans'?'一起商量，双方同意后再开始。':'记得那些为彼此留出的时间。';
  }
  document.body.dataset.page=paired?tab:'welcome';
  $('#intro').innerHTML=`<small>${s.guest?'TWIN PACT　/　我们的约定':Number(s.day.slice(5,7))+' 月 '+Number(s.day.slice(-2))+' 日　星期'+week[weekday(s.day)]}</small><h1>${heading}</h1><p>${sub}</p>`;
  if(paired)$('#intro').insertAdjacentHTML('beforeend',`<div class="together"><span aria-hidden="true">♥</span> 近七天有 <b>${together()}</b> 天一起打卡</div>`);
  if(practice){
    const target=s.tasks.find(x=>x.id===practice.id);
    html=button(esc(target.title)+' · '+(practice.end?'':'暂停中 ')+'<span class="digits"></span> →','practice',target,s.day,'','resume soft')+html;
  }
  if(lastView!==html){
    const view=$('#view'), focus=document.activeElement;
    const expanded=new Set([...view.querySelectorAll('details[open]')].map(x=>x.dataset.key));
    const match=el=>el.tagName===focus.tagName&&
      (el.tagName==='SUMMARY'?el.parentNode.dataset.key&&el.parentNode.dataset.key===focus.parentNode?.dataset.key:
      el.dataset.op&&JSON.stringify(el.dataset)===JSON.stringify(focus.dataset));
    const keep=view.contains(focus)&&!dlg.open&&s.scope===view.dataset.scope;
    view.innerHTML=html;
    view.dataset.scope=s.scope||'';
    for(const el of view.querySelectorAll('details[data-key]'))el.open=expanded.has(el.dataset.key);
    if(keep)[...view.querySelectorAll('summary,button')].find(match)?.focus({preventScroll:true});
    lastView=html;
    tick();
  }
}
// Only explicitly local Web Speech is permitted. MediaRecorder is a separate,
// per-clip, opt-in workflow and never submits a chat message.
function bindVoice(root,input,lock){
  const $=sel=>root.querySelector(sel);
  const mic=$('#mic'),record=$('#record'),stop=$('#stopVoice'),note=$('#voiceStatus');
  const consent=$('#audioConsent'),upload=$('#transcribe'),audio=$('#listen');
  const target=state.audioTarget, scope=state.scope;
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  const localCap=window.isSecureContext&&Recognition&&'processLocally' in Recognition.prototype&&typeof Recognition.available==='function';
  const type=window.isSecureContext&&navigator.mediaDevices?.getUserMedia&&window.MediaRecorder&&
    ['audio/mp4','audio/webm;codecs=opus','audio/webm'].find(t=>MediaRecorder.isTypeSupported?.(t));
  let session=null,blob=null,url='',busy=false;
  const alive=()=>root.isConnected&&dlg.open&&scope===state.scope;
  function status(msg){note.textContent=msg}
  function update(){
    mic.disabled=record.disabled=!!session||busy||!!blob;
    stop.hidden=!session;
    $('#clipReview').hidden=!blob;
    consent.disabled=busy;
    upload.disabled=!consent.checked||busy;
    $('#discardVoice').disabled=busy;
    lock(!!session||busy||!!blob);
  }
  function cleanup(){
    const old=session;
    session=null;
    clearTimeout(old?.timer);
    old?.stream?.getTracks().forEach(t=>t.stop());
    try{old?.recognition?.abort()}catch{}
    try{if(old?.recorder?.state==='recording')old.recorder.stop()}catch{}
    consent.checked=false;
    blob=null;
    if(url){audio.removeAttribute('src');URL.revokeObjectURL(url);url=''}
    if(alive())update();
  }
  function showText(text){
    const joined=(input.value+' '+text).trim();
    if(!text.trim()||joined.length>120)return status('没有有效短句或内容过长，请分段说。');
    input.value=joined;
    input.dispatchEvent(new Event('input'));
    status('转写已放进输入框。请检查并修改，尚未发给聊天模型。');
    input.focus();
  }
  if(!window.isSecureContext){
    $('#localSpeechInfo').textContent='当前页面不是安全上下文。iPhone 或 iPad 用普通局域网 HTTP 访问 Mac 时无法使用麦克风。移动设备需受信任的 HTTPS，Mac 本机可用环回地址。仍可打字。';
    return;
  }
  mic.hidden=!localCap;
  $('#localSpeechInfo').textContent=localCap?'设备端中文识别由浏览器处理，仅在已具备离线中文能力时启动。应用不上传音频。':
    '此浏览器无法确认设备端中文识别，已停用。';
  record.hidden=!type||!target;
  $('#recordInfo').textContent=!type?'此环境不支持安全录音，仍可打字。':!target?'服务器未启用录音转写。':
    '转写接收方：'+(target.url.startsWith('https://api.openai.com/')?'OpenAI 官方 API（可能计费）':'本机测试服务')+' · '+target.model+'。录音先留在浏览器，可试听或丢弃。上传后，应用服务器仅转发本段音频、格式、语言和模型参数，不保存录音文件。可能暴露私人谈话，接收方可能留存。请勿录入儿童或他人的私人信息。';
  mic.onclick=async()=>{
    const s=session={};
    update();status('正在检查设备端中文支持…');
    try{
      const supported=await Recognition.available({langs:['zh-CN'],processLocally:true});
      if(session!==s||!alive())return;
      if(supported!=='available'){cleanup();return status('设备没有可用的离线中文识别，未开始录音。')}
      const r=s.recognition=new Recognition();
      r.processLocally=true;
      if(r.processLocally!==true)throw Error();
      r.lang='zh-CN';r.continuous=true;r.interimResults=false;
      r.onstart=()=>{if(session===s)status('正在设备端识别，请说话。')};
      r.onresult=e=>{
        if(session!==s)return;
        s.text=Array.from(e.results).filter(x=>x.isFinal).map(x=>x[0].transcript).join('');
        status('识别中 · '+s.text);
      };
      r.onerror=e=>{
        if(session!==s)return;
        cleanup();status(e.error==='not-allowed'?'麦克风权限被拒绝，可继续打字。':'设备端识别失败，可继续打字。');
      };
      r.onend=()=>{
        if(session!==s||!alive())return;
        s.recognition=null;cleanup();showText(s.text||'');
      };
      r.start();s.timer=setTimeout(()=>stop.click(),30000);
    }catch{if(session===s){cleanup();status('设备端识别不可用，请检查麦克风权限或继续打字。')}}
  };
  record.onclick=async()=>{
    const s=session={};
    update();status('等待麦克风权限…');
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      if(!alive()||session!==s){stream.getTracks().forEach(t=>t.stop());return}
      s.stream=stream;
      const rec=s.recorder=new MediaRecorder(stream,{mimeType:type});
      const chunks=[];
      rec.ondataavailable=e=>{if(session===s&&e.data.size)chunks.push(e.data)};
      rec.onerror=()=>{if(session===s){cleanup();status('录音失败，请继续打字。')}};
      rec.onstop=()=>{
        if(session!==s||!alive())return;
        const clip=new Blob(chunks,{type});
        cleanup();
        if(!clip.size||clip.size>3145728)return status('录音为空或超过 3 MiB，请缩短。');
        blob=clip;audio.src=url=URL.createObjectURL(blob);
        status('已停止，尚未上传。请先试听。');update();
      };
      rec.start();s.timer=setTimeout(()=>stop.click(),30000);
      status('录音中 · 最长 30 秒，可随时停止。');
    }catch(e){
      if(session!==s)return;
      cleanup();status(e.name==='NotAllowedError'?'麦克风权限被拒绝，可继续打字。':'无法使用麦克风，可继续打字。');
    }
  };
  stop.onclick=()=>{
    if(!session)return;
    clearTimeout(session.timer);
    try{
      if(session.recognition)session.recognition.stop();
      else if(session.recorder){
        if(session.recorder.state==='recording')session.recorder.stop();
        session?.stream.getTracks().forEach(t=>t.stop());
      }else{cleanup();status('已取消')}
    }catch{cleanup();status('已停止')}
  };
  consent.onchange=update;
  $('#discardVoice').onclick=()=>{cleanup();status('本段已丢弃')};
  upload.onclick=async()=>{
    if(busy||!consent.checked||!blob||!alive())return;
    if(JSON.stringify(target)!==JSON.stringify(state.audioTarget)){cleanup();return status('接收方已变，请重新打开')}
    busy=true;consent.checked=false;update();status('仅上传这一段进行转写…');
    try{
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.onerror=reject;reader.readAsDataURL(blob);
      });
      if(!alive()||!blob)return;
      const res=await request('transcribe',{audio:data,format:type.startsWith('audio/mp4')?'mp4':'webm',
        audioConsent:true,audioTarget:target},()=>{});
      if(!alive())return;
      busy=false;cleanup();
      if(res?.text)showText(res.text);
      else status('转写未成功，本段已清除。可重新录音或打字。');
    }catch{busy=false;cleanup();status('未能处理录音，请重试。')}
  };
  const hide=()=>{if(document.hidden&&session){cleanup();status('页面已离开，录音已取消。')}};
  document.addEventListener('visibilitychange',hide);
  dlg.addEventListener('close',()=>{cleanup();document.removeEventListener('visibilitychange',hide)},{once:true});
}
function editor(t){
  const {scope,zone,me,names}=state,base=t?.id||0;
  const target=state.canChat?state.model:null,history=[];
  let draft=t?.chatSeed||{},terms={reward:t?.reward||'',weekly:t?.weekly||0,missed:t?.missedDefault?'':t?.missed||''};
  let previous='',approved='',pending=false,voiceLock=false,ready=false,failed=false;
  const choices=state.tasks.filter(x=>x.state==='active'&&!x.stop&&x.start<=state.day);
  const summary=x=>({days:x.days,time:x.time,...(x.every?{every:x.every,until:x.until,...(x.lunch?{lunch:true}:{})}:{})});
  modal(`<section id="conversation">
    <h2>${t?'商量调整':'新的约定'}</h2>
    <small>每周重复 · ${esc(zone)} · 仅应用内 · 关闭清空聊天</small>
    <div id="messages" role="log" aria-label="本次对话"></div>
    <div id="chatPlan" aria-live="polite" hidden></div>
    <div id="chatDates"></div>
    <small id="sharePlan" hidden>只发给 ${esc(names[1-me])} 核对约定，不附对话或录音。对方同意后${base?'次日':'当天'}生效。</small>
    <button id="confirmPlan" class="primary" hidden>确认并发给伙伴</button>
    <label>说说你的安排，或接着修改
      <textarea id="chatInput" rows="2" maxlength="120" placeholder="例：我每周一、三、五晚上七点练琴20分钟"></textarea></label>
    <div class="row"><button id="chatSend" class="primary">发给 AI</button>
      <button id="toggleVoice" aria-expanded="false" aria-controls="voiceBox">语音输入</button></div>
    <section id="voiceBox" hidden>
      <small id="localSpeechInfo"></small><button id="mic" hidden>开始设备端识别</button>
      <small id="recordInfo"></small><button id="record" hidden>开始录音 · 暂不上传</button>
      <button id="stopVoice" hidden>停止</button>
      <small id="voiceStatus" role="status"></small>
      <div id="clipReview" hidden><audio controls id="listen"></audio>
        <label class="check"><input type="checkbox" id="audioConsent">我同意将这一段录音发给上述转写服务</label>
        <button id="transcribe" class="primary" disabled>上传此段并转写</button>
        <button id="discardVoice">丢弃录音</button>
      </div>
    </section>
    <div id="chatNote" role="status"></div>
    <button id="refreshModel" hidden>重新检查 AI 状态</button>
    <details id="privacy" open><summary id="privacyLabel">使用 AI 前，先看发送范围</summary>
      <small id="chatRecipient"></small>
      <details id="sharedPicker"><summary id="sharedCount"></summary><div id="sharedList"></div></details>
      <details id="chatDisclosure"><summary>查看本轮发送内容</summary>
        <small>星期从周一 0 到周日 6。history 拆分成最近的用户和助手消息，其他字段组成当前消息。</small>
        <pre id="chatPayload"></pre></details>
      <div class="row"><button id="enableChat" class="soft">同意本次文字对话范围</button>
        <button id="declineChat">不同意</button></div>
    </details>
    <small>请勿输入真实儿童信息。文字授权不包含音频。</small>
  </section>`);
  const root=$('#conversation'),input=$('#chatInput'),note=$('#chatNote'),send=$('#chatSend'),confirm=$('#confirmPlan');
  const alive=()=>root.isConnected&&dlg.open&&state.scope===scope;
  const selected=()=>[...root.querySelectorAll('#sharedList input:checked')].map(box=>choices[+box.value]);
  const signature=()=>JSON.stringify([target,zone,selected().map(x=>[x.id,summary(x)])]);
  const context=()=>({zone,draft,shared:selected().map(summary),history:history.slice(-3),input:input.value.trim()});
  const prompts={title:'想坚持做什么？',who:'由谁来做？请说“我自己”或“伙伴”。',duration:'每次想做多久？也可以说“不设时长”。',
    time:'几点开始？请说清早晚，比如“晚上七点半”。',days:'每周要保留哪几天？这里只支持每周重复，不能设置单次例外。',
    zone:'请按 '+zone+' 说出具体时间。',until:'重复提醒到几点结束？应晚于开始时间。',
    incomplete:'AI 没有返回执行人和时间。请再说一次，例如“我自己，晚上七点”。',
    mismatch:'识别结果与原话不一致。请说明最终保留的星期和开始时间。',
    clarify:'请说清要替换还是新增，以及最终的开始时间。',weekly:'奖励要求超过约定天数，请说明每周完成几天领奖。',
    fixed:'调整时不能更换执行人。请说明原执行人的新安排，或另建约定。',repeat:'刚才已移动过时间，没有重复调整。请说最终时间，或明确说“再晚半小时”。',
    none:'请核对下面的安排。还想改什么，可以直接告诉我。'};
  function bubble(author,line){
    const p=document.createElement('p');
    if(author==='我')p.className='mine';
    p.textContent=author+' · '+line;
    $('#messages').append(p);
    $('#messages').scrollTop=$('#messages').scrollHeight;
  }
  function display(){
    const x=draft,days=x.days||[],interval=x.every||0;
    const person=x.who?names[x.who==='me'?me:1-me]:'执行人待定';
    const when=days.length===7?'每天':days.length?'每周'+days.map(i=>week[i]).join('、'):'星期待定';
    $('#chatPlan').hidden=false;
    $('#chatPlan').textContent=[
      (ready?'待你确认':previous?'草稿 · 待补充':'原约定')+' · '+person+' · '+(x.title||'动作待定'),
      when+(x.daysPending?'（待确认）':'')+' · '+(x.time||'时间待定')+
        (interval?' 至 '+(x.until||'待定')+'，每 '+interval+' 分钟'+(x.lunch?'，午休除外':''):'，当天一次'),
      (x.duration===undefined?'时长待定':x.duration?'每次 '+x.duration:'不设时长')+' · '+zone,
      terms.reward?(terms.weekly?'每周完成 '+terms.weekly+' 天':'当天完成')+'奖励 · '+terms.reward:'默认 · 互相鼓励，不设奖励',
      terms.missed?'未完成 · '+terms.missed:'默认 · 可以补做或一起调整'
    ].join('\n');
    $('#chatDates').replaceChildren();
    if(!ready)return;
    const rows=[];
    for(let i=base?1:0;i<(base?8:7);i++){
      const day=dayOffset(state.day,i);
      if(!days.includes(weekday(day)))continue;
      const slots=times({...x,start:state.day,state:'active'},day).filter(at=>i||at>=state.clock);
      if(!slots.length)continue;
      rows.push('<li>'+day+' 周'+week[weekday(day)]+' · '+slots[0]+(slots.length>1?' – '+slots.at(-1)+'（'+slots.length+' 次）':'')+'</li>');
    }
    $('#chatDates').innerHTML='<small>未来七天提醒预览 · 以伙伴同意时间为准</small><ul>'+rows.join('')+'</ul>'+
      (rows.length?'':'<small>本周期没有剩余提醒。</small>');
  }
  function update(){
    const enabled=!!target&&approved===signature();
    input.disabled=pending||voiceLock;
    $('#toggleVoice').disabled=pending||voiceLock;
    for(const el of root.querySelectorAll('#privacy button,#privacy input'))el.disabled=pending;
    $('#voiceBox').inert=pending;
    $('#refreshModel').disabled=voiceLock;
    send.disabled=!enabled||!input.value.trim()||pending||voiceLock;
    send.textContent=pending?'正在处理…':failed?'重试发送':'发给 AI';
    confirm.hidden=$('#sharePlan').hidden=!ready||!!input.value.trim()||voiceLock;
    confirm.disabled=pending;
    $('#chatPayload').textContent=JSON.stringify(context(),null,2);
    $('#sharedCount').textContent='可选 · 附上约定时间（已选 '+selected().length+' 项）';
    $('#enableChat').hidden=enabled;
    $('#declineChat').textContent=enabled?'撤回文字授权':'不同意';
    $('#privacyLabel').textContent=enabled?'已同意 · 查看内容或撤回':'使用 AI 前，先看发送范围';
  }
  $('#toggleVoice').onclick=()=>{
    const box=$('#voiceBox');
    box.hidden=!box.hidden;$('#toggleVoice').setAttribute('aria-expanded',String(!box.hidden));
    if(!box.hidden)box.scrollIntoView({block:'nearest'});
  };
  bindVoice(root,input,flag=>{voiceLock=flag;update()});
  $('#sharedList').innerHTML=choices.map((x,i)=>`<label class="check"><input type="checkbox" value="${i}">${esc(x.title)} · 周${x.days.map(j=>week[j]).join('、')} ${x.time}${x.every?' 至 '+x.until+' 每 '+x.every+' 分钟'+(x.lunch?' 午休除外':''):''}</label>`).join('')||'<small>暂无已生效的约定</small>';
  function revoke(msg){
    history.length=0;approved='';note.textContent=msg;update();
  }
  $('#sharedList').onchange=e=>{
    if(selected().length>4){e.target.checked=false;note.textContent='最多选四项';return}
    revoke('范围已变，请重新同意。之前的问答不会重发。');
  };
  $('#declineChat').onclick=()=>{
    for(const box of root.querySelectorAll('#sharedList input'))box.checked=false;
    revoke('已停用文字发送，不会自动重试。');
  };
  $('#enableChat').onclick=()=>{
    approved=signature();$('#privacy').open=false;
    note.textContent='点「发给 AI」才发送文字。';update();input.focus();
  };
  $('#privacy').hidden=!target;
  $('#refreshModel').hidden=!!target;
  if(target)$('#chatRecipient').textContent=recipient(target)+' · '+target.name+
    '。每次发送本句、最近最多三轮 AI 问答、当前安排草稿（含动作和执行角色）、时区、勾选的时间及固定指令和参数。默认不附其他约定，不自动附昵称、奖励、打卡、备注、附件或录音。原话和转写中包含的信息会随文字发送，服务可能留存。';
  else note.textContent='AI 未启用，当前无法生成约定。检查服务器配置后可重试。已有约定仍可使用。';
  $('#refreshModel').onclick=async()=>{
    const result=await request('status');
    if(!alive())return;
    if(!result?.canChat){note.textContent='AI 仍不可用，请稍后重试。';return}
    const raw=input.value;
    dlg.close();
    dlg.addEventListener('close',()=>{editor(t);$('#chatInput').value=raw;$('#chatInput').dispatchEvent(new Event('input'))},{once:true});
  };
  input.oninput=()=>{failed=false;if(target)note.textContent='';update()};
  input.onkeydown=e=>{
    if(!e.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();send.click()}
  };
  send.onclick=async()=>{
    if(!alive()||send.disabled||!target||approved!==signature())return;
    if(zone!==state.zone||JSON.stringify(target)!==JSON.stringify(state.model)||
       selected().some(x=>!state.tasks.some(n=>n.id===x.id&&n.state==='active'&&!n.stop&&JSON.stringify(summary(n))===JSON.stringify(summary(x)))))
      return revoke('模型或约定已变，请重新打开。');
    const payload=context();
    if(JSON.stringify(payload,null,2)!==$('#chatPayload').textContent)return;
    pending=true;update();note.textContent='正在整理你的安排…';
    let error='';
    const result=await request('chat',{...payload,target,policy:'chat-v2',consent:true,base,previous,shareIds:selected().map(x=>x.id)},msg=>error=msg);
    if(!alive())return;
    pending=false;
    if(!result?.draft||!result.preview||!Object.hasOwn(prompts,result.ask)){
      const safe=/^(模型服务返回 HTTP [1-5][0-9]{2}|模型草稿格式异常|未获得有效模型响应|模型超时，请稍后重试|连接中断，请检查网络并重试|本机等待超时|预览已失效，请重新打开对话|草稿发生变化，请重新打开|原约定已更新)$/.test(error);
      failed=true;note.textContent='AI 暂不可用 · '+(safe?error:'未取得有效结果')+'。已保留原话与上次草稿。';
      update();return;
    }
    draft=result.draft;terms=result.terms;previous=result.preview;
    ready=result.ask==='none';failed=false;
    const reply=(result.held?'这次没有改动，保留上一版。':'')+prompts[result.ask];
    history.push({user:payload.input,reply});if(history.length>3)history.shift();
    bubble('我',payload.input);bubble('AI',reply);
    input.placeholder='例：周三休息，晚半小时';
    input.value='';note.textContent='';display();update();
    dlg.scrollTop=0;
  };
  confirm.onclick=async()=>{
    if(!alive()||pending||!ready||voiceLock||input.value.trim()||!previous)return;
    pending=true;update();confirm.textContent='正在发给伙伴…';
    const result=await request('approveDraft',{preview:previous,confirm:true},()=>{});
    if(!alive())return;
    if(result){dlg.close();tab='plans';render();tell('已发给伙伴，等待对方同意');return}
    pending=false;update();confirm.textContent='重试确认';
    note.textContent='未确认发送成功。可在这里原样重试，或先核对约定列表。过期请重新打开。';
    note.scrollIntoView({block:'nearest'});
  };
  if(t)display();
  update();input.focus({preventScroll:true});dlg.scrollTop=0;
}
function devices(){
  modal(`<h2>我的设备</h2><p>当前身份 · ${esc(state.names[state.me])}</p>
    <p>在另一台设备输入此码将获得你的全部权限。只给自己使用。</p>
    <button id="link">生成我的设备码</button>
    <h3>AI 助手</h3><p id="modelStatus">${state.model?esc(recipient(state.model))+' · '+esc(state.model.name)+'。仅在你确认发送后请求，未验证连接。':state.missingModelKey?'未连接 · 服务器未获得 OPENAI_API_KEY，无法新建约定。':'服务器未启用模型，暂不能新建或调整约定。'}</p>
    <h3>提醒设置</h3><button id="preferences" class="soft">我的提醒</button>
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
  if(b.dataset.tab){tab=b.dataset.tab;render();window.scrollTo(0,0);return}
  if(b.id==='weeklyReport')return weekly();
  if(b.id==='preferences')return reminderSettings();
  if(b.id==='account')return devices();
  if(b.id==='pair')return invite('partner');
  if(b.id==='calendar')return exportWeek();
  if(b.id==='link')return invite('device');
  if(b.dataset.start)return editor();
  if(b.id==='add')return editor();
  if(['logout','revoke'].includes(b.id)&&confirm('确认'+b.textContent+'？')){
    if(await request(b.id)){dlg.close();tab='today';render()}
    return;
  }
  const {op,id,day,at}=b.dataset;
  if(!op)return;
  const t=state.tasks.find(x=>x.id===+id);
  if(op==='respond'){
    if(await request(op,{id:+id,day,reply:at}))tell('已告诉伙伴');
    return;
  }
  if(op==='praise'){
    modal('<h2>选一句送给伙伴</h2><div class="row">'+Object.entries(praise).map(([k,s])=>'<button data-praise="'+k+'">'+s+'</button>').join('')+'</div>');
    for(const btn of document.querySelectorAll('[data-praise]'))btn.onclick=async()=>{
      if(await request('cheer',{id:+id,day,at,phrase:btn.dataset.praise}))dlg.close();
    };
    return;
  }
  if(op==='practice')return showPractice(state.tasks.find(x=>x.id===practice?.id)||t);
  if(op==='askMenu')return askMenu(t,day);
  if(op==='ask'){
    if(await request(op,{id:+id,day,kind:at})){dlg.close();tell('已邀请伙伴')}
    return;
  }
  if(op==='edit')return editor(t);
  if(op==='retire'){
    if(confirm('发给伙伴确认，明天起结束这份约定？'))await request('propose',{...t,base:+id,retire:true,records:undefined,rewards:undefined,moments:undefined});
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
        <small>${esc(state.names[t.who])} 主动分享，未经系统验证。查看不会自动确认。</small>
        ${state.me!==t.who&&!t.records[day][at].verify?'<button id="verifyPhoto" class="primary">确认这次打卡</button>':''}
        ${state.me===t.who?button(tag?'删除'+label:'删除这张图片','removePhoto',t,day,at):''}`);
      $('#body').dataset.photo=t.records[day][at].photo;
      const verify=$('#verifyPhoto');
      if(verify)verify.onclick=async()=>{
        verify.disabled=true;
        const ok=await request('verify',{id:+id,day,at});
        if(!verify.isConnected)return;
        verify.disabled=false;
        if(ok){dlg.close();tell('已确认这次打卡')}
      };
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
    modal(`<h2>分享打卡</h2><p>${esc(t.title)} · ${at}</p><form id="note"><small>只与 ${esc(state.names[1-t.who])} 分享，不会发给 AI。也可以不上传。</small>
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
  const form=e.target, data=Object.fromEntries(new FormData(form));
  let op=form.getAttribute('id');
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
  if(op==='done'){
    data.requestId=form.dataset.requestId||ref();
    form.dataset.requestId=data.requestId;
  }
  const submit=e.submitter,caption=submit?.textContent;
  submit?.setAttribute('disabled','');
  if(submit)submit.textContent='正在保存…';
  const res=await request(op,data);
  if(submit)submit.textContent=caption;
  submit?.removeAttribute('disabled');
  if(!res)return;
  if(!form.isConnected&&op==='done')return;
  dlg.close();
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
