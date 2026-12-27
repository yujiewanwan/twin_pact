'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const I=require('../../src/main/resources/static/insights.js');
const plan={state:'active',title:'虚构 20 分钟',id:1,who:0,time:'18:30',days:[0,1,2,3,4,5,6],every:0,records:{}};
const s={day:'2026-01-05',me:0,clock:'18:21',stamp:1000,tasks:[plan]};
const slots=(t,day)=>t.days.includes((new Date(day).getUTCDay()+6)%7)?[t.time]:[];
const rec=(day,at)=>({when:day+'T'+at+':00+08:00'});
const history={...plan,records:Object.fromEntries([1,2,3].map(i=>{
  const d='2026-01-0'+i;
  return [d,{'18:30':rec(d,'18:50')}];
}))};
test('Conflicts use duration, owner, weekdays and exclude the edited task',()=>{
  let d={...plan,time:'18:45'};
  const p=I.schedule(s,d,slots);
  assert.equal(p.original.clashes,7);
  assert.equal(p.options[0].time,'19:00');
  assert.equal(I.schedule(s,{...d,who:1},slots).original.clashes,0);
  assert.equal(I.schedule(s,{...d,base:1},slots).original.clashes,0);
  assert.equal(I.schedule({...s,tasks:[{...plan,days:[0]}]},{...d,days:[6]},slots).original.clashes,0);
});
test('Repeated slots retain count and end interval around lunch',()=>{
  const d={...plan,time:'11:00',until:'14:00',every:60,lunch:true};
  const p=I.schedule(s,d,slots);
  assert.equal(p.original.count,3);
  assert.ok(p.options.length);
  for(const c of p.options)assert.equal(c.count,3);
  assert.equal(I.schedule(s,{...d,every:1},slots),null);
  assert.equal(I.schedule(s,{...d,time:'12:00',until:'12:30'},slots),null);
});
test('Cold start and median timing ignore makeup and outliers',()=>{
  assert.equal(I.rhythm(s,plan).lead,0);
  const t=structuredClone(history);
  t.records['2026-01-04']={'18:30':rec('2026-01-04','14:00')};
  t.records['2025-12-31']={'18:30':{madeUp:true,...rec('2025-12-31','13:00')}};
  assert.deepEqual(I.rhythm(s,t),{lead:10,n:4,delay:20,typical:1130});
  assert.equal(I.schedule({...s,tasks:[t]},{...plan,base:1},slots).options[0].time,'18:45');
});
test('Pre-alert, due, pause, quiet hours, focus and completed suppression',()=>{
  const p={mode:'smart',quiet:true,from:'21:00',to:'07:00'};
  const state={...s,tasks:[history]};
  assert.equal(I.alerts(s,p,slots).length,0);
  assert.equal(I.alerts(state,p,slots)[0].early,true);
  assert.equal(I.alerts({...state,clock:'18:30'},p,slots)[0].early,false);
  assert.equal(I.alerts(state,p,slots,true).length,0);
  assert.equal(I.alerts({...state,clock:'22:00'},p,slots).length,0);
  assert.ok(I.quiet(p,'06:59')&&!I.quiet(p,'07:00'));
  assert.equal(I.alerts({...state,clock:'18:30',tasks:[{...plan,snooze:{day:s.day,at:plan.time,until:1001}}]},p,slots).length,0);
  assert.equal(I.alerts({...state,clock:'18:30',tasks:[{...plan,records:{[s.day]:{'18:30':{}}}}]},p,slots).length,0);
});
test('ISO week crosses year, early tasks and joint memories stay separate',()=>{
  const partner={...history,who:1,moments:{'2026-01-01':{status:'met'}}};
  const state={...s,tasks:[history,partner]};
  const last=I.report(state,true,slots);
  assert.equal(last.start,'2025-12-29');
  assert.deepEqual([last.done,last.total,last.days,last.shared,last.met],[3,7,3,3,1]);
  assert.equal(I.report(state,false,slots).total,0);
  const early={...plan,records:{[s.day]:{'18:30':{}}}};
  assert.equal(I.report({...s,tasks:[early]},false,slots).done,1);
});
test('Pattern comparison requires three distinct days per bucket',()=>{
  assert.equal(I.patterns(s,plan,slots).length,2);
  assert.equal(I.patterns(s,plan,(t,d)=>d>s.day.slice(0,8)+'02'?[t.time]:[]),null);
  const t={...plan,records:{'2026-01-03':{'18:30':{}}}};
  assert.equal(I.patterns(s,t,slots)[0].label,'周末');
});
