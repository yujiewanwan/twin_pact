"""Build the standalone, synthetic role-play demo in the current directory."""
from pathlib import Path
import base64
WEB=Path(__file__).resolve().parents[2]/'src/main/resources/static'
art='data:image/png;base64,'+base64.b64encode((WEB/'valley.png').read_bytes()).decode()
html=(WEB/'index.html').read_text().replace('<link rel="stylesheet" href="/style.css">','<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; form-action \'none\'"><style>'+(WEB/'style.css').read_text().replace('/valley.png',art)+'#account{display:none}#demoBar{margin-bottom:14px}#demoBar small{flex:1;min-width:155px}</style>')
html=html.replace('<main>','<main><div class="row" id="demoBar"><small>离线演示 · 虚构数据 · 刷新重置<br>仅体验操作，请勿输入真实信息</small><button id="switch" class="soft"></button></div>')
html=html.replace('<script src="/insights.js"></script>','<script>'+(WEB/'insights.js').read_text()+'</script>')
js=(WEB/'app.js').read_text()
demo="""
const example=(id,title,who,time)=>({id,title,who,time,days:[0,1,2,3,4,5,6],every:0,start:'2026-06-10',state:'active',author:1-who,records:{},rewards:{},missed:'一起商量，可以补做或调整',reward:''});
const walk={...example(1,'起来走一走 · 2 分钟',0,'09:00'),every:60,until:'17:00',lunch:true};
const reading={...example(2,'读英语 15 分钟',1,'14:00'),reward:'一起选一本故事书'};
state={day:'2026-06-10',clock:'15:05',zone:'Asia/Shanghai',me:0,names:['海星','小树'],tasks:[walk,reading,example(3,'练琴 20 分钟',1,'18:30'),{...example(4,'睡前读书 10 分钟',0,'20:30'),state:'pending'}],stamp:1};
walk.records[state.day]=Object.fromEntries(['09:00','10:00','11:00','13:00','14:00'].map(t=>[t,{note:''}]));
reading.records[state.day]={'14:00':{note:'今天读完了小狐狸的故事！'}};
reading.rewards[state.day]=[];
state.tasks[2].moments={[state.day]:{status:'waiting',votes:[],kind:'listen'}};
let nextId=5;
$('#switch').onclick=()=>{state.me=1-state.me;tab='today';render()};
async function request(op,d={}){
 const t=state.tasks.find(v=>v.id===d.id),day=d.day,at=d.at;
 if(op==='propose'){
  if(!d.days.length||!d.title.trim()||d.every&&d.every<15){tell('请检查标题、星期和间隔');return null}
  state.tasks.push({...d,id:nextId++,author:state.me,state:'pending',records:{},rewards:{},missed:d.missed||'一起商量，可以补做或调整'});
 }else if(op==='accept'){
  if(t.base)state.tasks.find(v=>v.id===t.base).stop='2026-06-11';
  t.state='active';t.start=t.base?'2026-06-11':state.day;
  if(t.retire)state.tasks=state.tasks.filter(v=>v!==t);
 }else if(op==='decline')state.tasks=state.tasks.filter(v=>v!==t);
 else if(op==='ask'){t.moments??={};t.moments[day]={kind:d.kind,votes:[],status:'waiting'}}
 else if(op==='respond')t.moments[day].status=d.reply;
 else if(op==='withdraw')t.moments[day].status='closed';
 else if(op==='met'){
  const m=t.moments[day];
  if(!m.votes.includes(state.me))m.votes.push(state.me);
  if(m.votes.length===2)m.status='met';
 }
 else if(op==='done'){
  t.records[day]??={};t.records[day][at]={note:d.note||''};
  if(t.reward&&Object.keys(t.records[day]).length===times(t,day).length&&!t.weekly)t.rewards[day]??=[];
 }else if(op==='cheer'||op==='verify'){t.records[day][at][op]=true;if(d.phrase)t.records[day][at].phrase=d.phrase;}
 else if(op==='removeNote')t.records[day][at].note='';
 else if(op==='reward')t.rewards[day].push(state.me);
 else if(op==='nudge')t.nudge={day,at};
 else if(op==='snooze')t.snooze={day,at,until:601};
 render();return state;
}
"""
js=js[:js.index('async function request(')]+demo+js[js.index('function recipient('):]
js=js[:js.index("\nrequest('status');")]+"\nrender();\n"+js[js.index("dlg.addEventListener('close'"):]
js=js[:js.index('async function previewFile')]
js=js.replace("function render(){","function render(){\n  $('#switch').textContent='切换到'+state.names[1-state.me];").replace("s.zone+' · '+s.clock+' 已同步 · 仅打开页面时提醒'","'演示时间固定 · 同一页面切换角色 · 不联网、不保存'").replace('图片功能已关闭，服务器缺少 Pillow 或图片编解码支持。仍可文字打卡。','离线演示仅支持文字，不会上传内容。').replace(":'已同步'",":'演示已更新'").replace('已发给伙伴','演示已提交，请切换角色确认')
js=js.replace('sessionStorage.getItem(\'practice\')','null').replace("function remember(){","function remember(){return;")
assert 'fetch(' not in js
Path('TwinPact-v3-Demo.html').write_text(html.replace('<script src="/app.js"></script>','<script>'+js+'</script>'))
