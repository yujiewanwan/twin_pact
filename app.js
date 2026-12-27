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
async function request(op, fields={}){
  const status=op==='status', auxiliary=['photo','suggest','advise','calendar'].includes(op);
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
function showOptions(f,t,review){
  const root=$('#options');
  const d={who:+f.who.value,title:f.title.value.trim(),base:t?.id,time:f.time.value,
    until:f.until.value,every:+f.every.value,lunch:f.lunch.checked,
    days:[...f.day].filter(x=>x.checked).map(x=>+x.value)};
  const result=Insights.schedule(state,d,times);
  if(!result){root.textContent='请先检查日期、时间、午休和间隔。';return}
  const {options,original,duration,pattern,start}=result;
  const label=o=>o.time+(d.every?' – '+o.until:'');
  root.innerHTML=`<small>本地排程 · 从 ${start} 起七天，按每次 ${duration} 分钟估算，以原时间为中心搜索前后三小时。只看执行人已同意的约定，不读取外部日历。</small>
    <p>${original.clashes?'原计划有 '+original.clashes+' 个时段重叠。':'原计划没有重叠。'}
    ${pattern?.n>=3?'近 14 天常在 '+Insights.time(pattern.typical)+' 打卡。':''}</p>
    <div class="row">${options.map((o,i)=>`<button type="button" data-slot="${i}" class="${i?'':'soft'}">${i?'':'建议 '}${label(o)}</button>`).join('')||'附近三小时没有合适的空档，请换时间或日期。'}</div>
    <small>选一个时间只会更新草稿，今天已过的时段也可能列出。</small><div class="assistant"></div>`;
  for(const btn of root.querySelectorAll('[data-slot]'))btn.onclick=()=>{
    const choice=options[+btn.dataset.slot];
    const latest=Insights.schedule(state,d,times);
    if(!latest?.options.some(x=>x.time===choice.time)){showOptions(f,t,review);return}
    f.time.value=choice.time;
    if(d.every)f.until.value=choice.until;
    delete $('#plan').dataset.requestId;
    review();
    root.textContent='草稿已改为 '+label(choice)+'，请核对后发给伙伴。';
  };
  if(d.who===state.me&&options.length>1)
    modelChoice(root.querySelector('.assistant'),'schedule',options.map(x=>[x.distance,x.habitGap,x.count]),
      '偏离原计划分钟数、偏离参考时间分钟数、每日次数',({choice,action},out)=>{
        out.textContent='AI 建议选 '+label(options[choice])+'。'+['试着保持熟悉的节奏。','开始前留一点准备时间。','先从一个小步骤开始。'][action]+' 请点上方时间自行选择。';
      });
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
    $('#arrange').click();
    $('#arrange').scrollIntoView({block:'center'});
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
  return `<article><small>${esc(state.names[t.author])} 提出 · ${esc(state.names[t.who])} 执行</small>
    <h3>${pending&&orig?(t.retire?'明天起结束 ':'明天起调整「'+esc(orig.title)+'」为 '):''}${esc(t.title)}</h3>
    ${pending&&orig&&!t.retire?`<details class="before" open><summary>原来的安排</summary>
      <small>周${orig.days.map(d=>week[d]).join('、')} · ${orig.time}${orig.every?' 至 '+orig.until+' 每 '+orig.every+' 分钟'+(orig.lunch?'（午休除外）':''):''}<br>
      ${orig.weekly?'每周 '+orig.weekly+' 天':'当天完成'} · ${esc(orig.reward)||'互相鼓励'} · ${esc(orig.missed)}</small></details><strong>新安排</strong>`:''}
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
      else html=active.map(inbox).join('')+(pending.length?'<button class="soft" data-tab="plans">有 '+pending.length+' 份约定等确认 →</button>':'')+
        '<div class="grid">'+[s.me,1-s.me].map(i=>{
          const tasks=active.filter(t=>t.who===i);
          const past=s.tasks.filter(t=>t.who===i).map(t=>daily(t,dayOffset(s.day,-1))).join('');
          const progress=dayProgress(i);
          return `<section class="person ${i===s.me?'mine':'theirs'}">
            <div class="personHeading"><span class="portrait p${i}">${esc([...s.names[i]][0])}</span>
              <h2>${i===s.me?'我的任务':esc(s.names[i])+'的任务'}</h2>
              <small>${progress.all?'已完成 '+progress.done+' / '+progress.all+' 项':'今天休息'}</small>
            </div>
            ${tasks.map(t=>daily(t,s.day)).join('')||`<article>今天还没有任务<div class="row"><button class="soft" data-start="${i}">${i===s.me?'给自己':'给伙伴'}提个约定 →</button></div></article>`}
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
    <div class="row"><button type="button" id="parse" class="soft">用本地规则</button><button type="button" id="walk">工作日走一走</button><button type="button" data-example="每天晚上6点半练琴20分钟">练琴</button><button type="button" data-example="工作日晚上7点读英语15分钟">读英语</button><button type="button" id="ai" hidden>同意发送这句话，请模型起草</button></div><small id="availability"></small>
    <small id="hint"></small></div>
    <label>谁来做<select name="who" ${t?'disabled':''}>${[me,1-me].map(i=>`<option value="${i}" ${i===d.who?'selected':''}>${esc(state.names[i])}${i===me?'（我）':''}</option>`).join('')}</select></label>
    <label>做什么<input required maxlength="48" name="title" value="${esc(d.title)}" placeholder="练琴 20 分钟"></label>
    每周哪几天<div class="days">${[...week].map((w,i)=>`<label><input type="checkbox" name="day" value="${i}" ${d.days.includes(i)?'checked':''}><span>${w}</span></label>`).join('')}</div>
    <div class="row"><label>提醒时间<input required name="time" type="time" value="${d.time}"></label>
    <label>间隔（分钟）<input name="every" type="number" min="0" max="240" required value="${d.every||0}"></label></div>
    <small>0 表示每天一次，重复可填 15–240。按 ${esc(state.zone)}，仅网页打开时提醒。</small>
    <label id="break" ${d.every?'':'hidden'}><input type="checkbox" name="lunch" ${d.lunch?'checked':''}> 12:00–13:00 午休，不安排任务</label>
    <label id="end" ${d.every?'':'hidden'}>最晚提醒<input name="until" type="time" value="${d.until||'18:00'}"></label>
    <button type="button" class="soft" id="arrange">帮我找空档</button><div id="options" aria-live="polite"></div>
    <label>奖励（可选）<input name="reward" maxlength="64" value="${esc(d.reward)}" placeholder="默认互相鼓励"></label>
    <label id="rewardRule" ${d.reward?'':'hidden'}>什么时候可以领奖
      <select name="weekly"><option value="0">当天全部完成</option>
      ${[1,2,3,4,5,6,7].map(i=>`<option value="${i}" ${d.weekly===i?'selected':''}>每周完成 ${i} 天（周一至周日）</option>`).join('')}</select>
      <small>每天做完全部时段算一天。周奖励按每份约定单独计算，每周最多一次。变更后新约定重新累计，已经获得的保留。</small>
    </label>
    <label>没做完怎么办（可选）<input name="missed" maxlength="64" value="${esc(d.missed)}" placeholder="一起商量，可以补做或调整"></label>
    <div id="review" class="box"></div><p class="muted">本人打卡，伙伴可确认。双方同意后${t?'次日':'当天'}生效。请先核对所有安排。</p>
    <button class="primary">发给伙伴确认</button></form>`);
  const f=$('#plan').elements;
  $('#arrange').onclick=()=>showOptions(f,t,review);
  function review(){
    $('#options').replaceChildren();
    const days=[...f.day].filter(x=>x.checked).map(x=>week[x.value]);
    $('#review').textContent=[state.names[+f.who.value],f.title.value||'待填写',
      days.length===7?'每天':days.length?'周'+days.join('、'):'请选择日期',
      f.time.value+(+f.every.value?' 至 '+f.until.value+' 每 '+f.every.value+' 分钟'+(f.lunch.checked?'（午休除外）':''):''),
      f.reward.value?f.weekly.selectedOptions[0].text+' → '+f.reward.value:'互相鼓励'].join(' · ');
  }
  $('#plan').oninput=review;
  for(const btn of document.querySelectorAll('[data-example]'))btn.onclick=()=>{
    $('#phrase').value=btn.dataset.example;
    $('#parse').click();
  };
  review();
  f.reward.oninput=()=>$('#rewardRule').hidden=!f.reward.value.trim();
  f.every.oninput=()=>$('#break').hidden=$('#end').hidden=!+f.every.value;
  $('#walk').onclick=()=>{$('#phrase').value='工作日每隔一小时走一走';$('#parse').click()};
  const fill=result=>{
    delete $('#plan').dataset.requestId;
    for(const key of ['title','time','every','until'])f[key].value=result[key];
    if('lunch' in result)f.lunch.checked=result.lunch;
    for(const box of f.day)box.checked=result.days.includes(+box.value);
    f.every.oninput();review();
    $('#hint').textContent='本地规则草稿 · 请检查日期、时间和执行人。';
  };
  const ai=$('#ai'), info=$('#availability'), phrase=$('#phrase');
  const target=state.model;
  ai.hidden=!target;
  info.textContent=target?
    '接收方为'+recipient(target)+' · '+target.name+
    '。点击发送仅提交上面一句话及固定安排指令，不附带打卡、昵称或其他表单。服务可能留存输入，请勿填写儿童或个人信息。':
    state.missingModelKey?'OpenAI 未连接，服务器缺少 OPENAI_API_KEY。可用本地规则或手填。':'AI 模型未启用，可用本地规则或手填。';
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
    <h3>AI 助手</h3><p id="modelStatus">${state.model?esc(recipient(state.model))+' · '+esc(state.model.name)+'。仅在你确认发送后请求，未验证连接。':state.missingModelKey?'未连接 · 服务器未获得 OPENAI_API_KEY，当前使用本地规则。':'当前使用本地规则，服务器未启用模型。'}</p>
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
  if(b.dataset.start){editor();$('#plan').elements.who.value=b.dataset.start;$('#plan').oninput();return}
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
