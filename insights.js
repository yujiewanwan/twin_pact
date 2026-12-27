'use strict';
// Pure computations on the current pair's wall-clock snapshot. No network or storage.
const Insights=(()=>{
  const shift=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
  const weekday=d=>(new Date(d).getUTCDay()+6)%7;
  const minute=s=>Number(s.slice(0,2))*60+Number(s.slice(3,5));
  const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  const median=xs=>xs.length?[...xs].sort((a,b)=>a-b)[Math.floor((xs.length-1)/2)]:null;
  function length(t){
    const n=Number(t.title.match(/(\d+)\s*(?:分钟|min)/i)?.[1]);
    const hours=t.title.match(/(\d+(?:\.\d+)?)\s*小时/);
    return n||(!t.every&&hours?Math.round(+hours[1]*60):!t.every&&t.title.includes('半小时')?30:t.every?5:15);
  }
  function samples(s,t){
    const start=shift(s.day,-13),result=[];
    for(const [day,recs] of Object.entries(t.records||{})){
      if(day<start||day>s.day)continue;
      for(const [at,r] of Object.entries(recs)){
        if(r.madeUp||!r.when?.startsWith(day+'T'))continue;
        const actual=minute(r.when.slice(11,16));
        if(Number.isFinite(actual))result.push({actual,delta:actual-minute(at)});
      }
    }
    return result;
  }
  function rhythm(s,t){
    const points=samples(s,t);
    const delay=median(points.map(p=>p.delta));
    return {n:points.length,delay,typical:median(points.map(p=>p.actual)),
      lead:points.length<3||delay<5?0:delay>=15?10:5};
  }
  function range(s,start,end,slots,cutoff){
    const rows=[],dates=new Set();
    let met=0,shared=0;
    for(const t of s.tasks){
      if(t.state!=='active')continue;
      const row={t,total:0,done:0,makeup:0,days:0,cheers:0};
      for(let day=start;day<=end;day=shift(day,1)){
        if(t.moments?.[day]?.status==='met')met++;
        if(t.who!==s.me)continue;
        let count=0;
        for(const at of slots(t,day)){
          const r=t.records[day]?.[at];
          if(day===end&&at>cutoff&&!r)continue;
          row.total++;
          if(!r)continue;
          count++;
          row.done++;
          if(r.madeUp)row.makeup++;
          if(r.cheer)row.cheers++;
        }
        if(count){row.days++;dates.add(day)}
      }
      if(row.total)rows.push(row);
    }
    for(const day of dates)if(s.tasks.some(t=>t.who!==s.me&&Object.keys(t.records[day]||{}).length))shared++;
    const sum=k=>rows.reduce((n,r)=>n+r[k],0);
    return {start,end,rows,met,shared,days:dates.size,done:sum('done'),total:sum('total'),makeup:sum('makeup'),cheers:sum('cheers')};
  }
  function report(s,previous,slots){
    const start=shift(s.day,-weekday(s.day)-(previous?7:0));
    const end=previous?shift(start,6):s.day,cutoff=previous?'23:59':s.clock;
    const now=range(s,start,end,slots,cutoff);
    const before=range(s,shift(start,-7),shift(end,-7),slots,cutoff);
    // No grading or streak loss. The timestamp measures logging, not practice.
    for(const row of now.rows){
      const old=before.rows.find(x=>x.t.id===row.t.id);
      row.prior=old?.done??null;
      row.priorTotal=old?.total??null;
    }
    return {...now,before};
  }
  // Compare scheduled opportunities, never infer why someone did or did not log.
  function patterns(s,t,slots){
    const buckets=Array.from({length:5},()=>({days:new Set(),done:0,total:0}));
    for(let i=0;i<14;i++){
      const day=shift(s.day,-i);
      for(const at of slots(t,day)){
        const hit=t.records[day]?.[at];
        if(!i&&at>s.clock&&!hit)continue;
        for(const index of [weekday(day)<5?0:1,at<'12:00'?2:at<'18:00'?3:4]){
          const bucket=buckets[index];
          bucket.days.add(day);
          bucket.total++;
          if(hit)bucket.done++;
        }
      }
    }
    const labels=['工作日','周末','上午','下午','晚上'];
    const pairs=[[0,1],[2,3],[3,4],[2,4]].filter(([a,b])=>buckets[a].days.size>=3&&buckets[b].days.size>=3);
    const rate=i=>buckets[i].done/buckets[i].total;
    const gap=([a,b])=>Math.abs(rate(a)-rate(b));
    const best=pairs.sort((a,b)=>gap(b)-gap(a))[0];
    if(!best)return null;
    return best.sort((a,b)=>rate(b)-rate(a)).map(i=>({label:labels[i],done:buckets[i].done,total:buckets[i].total}));
  }
  function schedule(s,d,slots){
    const first=minute(d.time), last=d.every?minute(d.until):first;
    if(!d.days.length||!Number.isInteger(first)||!Number.isInteger(last)||last<first||
      (d.every&&(!Number.isInteger(d.every)||d.every<15||d.every>240||last===first)))return null;
    const start=shift(s.day,d.base?1:0),span=last-first;
    const tasks=s.tasks.filter(x=>x.who===d.who&&x.state==='active'&&x.id!==d.base);
    const busy=[];
    for(let i=0;i<7;i++){
      const day=shift(start,i);
      if(!d.days.includes(weekday(day)))continue;
      busy.push(tasks.flatMap(t=>slots(t,day).map(at=>[minute(at),minute(at)+length(t)])));
    }
    const history=s.tasks.find(t=>t.who===s.me&&d.who===s.me&&t.id===d.base)||
      s.tasks.find(t=>t.who===s.me&&d.who===s.me&&t.title===d.title&&t.state==='active');
    const pattern=history&&!d.every&&!history.every?rhythm(s,history):null;
    const anchor=pattern?.n>=3?pattern.typical:first;
    const duration=length(d);
    if(!Number.isSafeInteger(duration)||duration<1||duration>1440)return null;
    function inspect(m){
      const times=[];
      for(let at=m;at<=m+span;at+=d.every||1440){
        if(!d.every||!d.lunch||at<720||at>=780)times.push(at);
      }
      if(!times.length)return null;
      const clashes=busy.reduce((n,events)=>n+times.filter(at=>events.some(([a,b])=>a<at+duration&&b>at)).length,0);
      return {time:time(m),until:time(m+span),clashes,count:times.length,
        distance:Math.abs(m-first),habitGap:Math.abs(m-anchor)};
    }
    const original=inspect(first);
    if(!original)return null;
    const options=[];
    for(let m=first%15;m+span+duration<=1440;m+=15){
      if(m<Math.min(420,first)||m+span>Math.max(1260,last)||Math.abs(m-first)>180)continue;
      const c=inspect(m);
      if(c&&c.count===original.count&&!c.clashes)options.push(c);
    }
    options.sort((a,b)=>a.distance+2*a.habitGap-b.distance-2*b.habitGap);
    return {original,options:options.slice(0,3),duration,pattern,start};
  }
  function quiet(p,clock){
    if(!p.quiet||p.from===p.to)return false;
    return p.from<p.to?clock>=p.from&&clock<p.to:clock>=p.from||clock<p.to;
  }
  // Snoozing carries its own eligibility timestamp. Only the most recent overdue
  // slot is surfaced, even if several intervals passed while the device slept.
  function alerts(s,p,slots,focused){
    if(quiet(p,s.clock)||p.mode==='off'||focused)return [];
    const out=[];
    for(const t of s.tasks){
      if(t.who!==s.me||t.state!=='active')continue;
      const open=slots(t,s.day).filter(at=>!t.records[s.day]?.[at]);
      const due=open.filter(at=>at<=s.clock).at(-1);
      const at=due||open[0];
      if(!at)continue;
      const snooze=t.snooze?.day===s.day&&t.snooze.at===at?t.snooze.until:0;
      if(snooze>s.stamp)continue;
      const lead=p.mode==='smart'?rhythm(s,t).lead:Number(p.mode);
      if(!due&&!(lead>0&&minute(at)-minute(s.clock)<=lead))continue;
      const nudge=t.nudge?.day===s.day&&t.nudge.at===at;
      out.push({t,at,nudge,early:!due,key:[t.id,at,!!due,!!nudge,snooze].join('-')});
    }
    return out.sort((a,b)=>Number(b.nudge)-Number(a.nudge)||Number(a.early)-Number(b.early)||a.at.localeCompare(b.at));
  }
  return {schedule,report,rhythm,alerts,quiet,time,patterns};
})();
if(typeof module!=='undefined')module.exports=Insights;
