'use strict';
const $=id=>document.getElementById(id);
const NS='http://www.w3.org/2000/svg',COL={e:'#2b3846',u:'#b66ed9',w:'#a98a3f',o:'#91a3b4'};
let lang='en';
const T=(en,fr)=>lang==='fr'?fr:en, dec=n=>String(n).replace('.',lang==='fr'?',':'.');
let labels;
function translatedLabels(){
 labels=lang==='fr'?{fix:'Correction',write:'Implémentation',planner:'Planification',spec:'Revue spéc.',rule:'Revue règles',merge:'Merge',gate:'Gate'}:{fix:'Fix',write:'Implementation',planner:'Planning',spec:'Spec review',rule:'Rule review',merge:'Merge',gate:'Gate'};
}
translatedLabels();
const gateKindLabels=r=>({targeted:T('Targeted gate','Gate partiel'),full:T('Full gate','Gate complet'),shadow:T('Shadow gate (full + targeted)','Gate shadow (full + partiel)'),plan:T('Plan gate','Gate de plan')}[r.gateKind]||T('Gate (type unknown)','Gate (type inconnu)'));
const taskLabel=r=>r.role==='gate'?gateKindLabels(r):labels[r.role];
const gateBadge=r=>({targeted:'P',full:'F',shadow:'S',plan:'Plan'}[r.gateKind]||'?');
// The color of a block says what the agent does. Red is kept for failures. These colors stay apart for color-blind readers
// too, so check them again before you change one (unknown time is hatched for that reason).
const TASK_COLORS={write:'#52d6a5',fix:'#e06fb8',review:'#5b9df5',planner:'#e8e2f5',machine:'#8fa3b5'};
const taskOf=r=>({spec:'review',rule:'review',merge:'machine',gate:'machine'}[r.role]||r.role);
const colorOf=r=>TASK_COLORS[taskOf(r)];
// An agent's run without real times is hatched in the color of its task: the place was taken, the work inside it is not known.
const UNTIMED_STRIPE='#17212c';
const fillOf=(r,k)=>k==='o'||k==='p'?COL.o:k!=='a'?COL.w:isTimed(r)?colorOf(r):'url(#'+(isObserved(r)?'observed-':'untimed-')+taskOf(r)+')';
const UNKNOWN_FILL='repeating-linear-gradient(135deg,#b66ed9 0 3px,#6d4a86 3px 6px)';
// One row for each agent the loop can run at the same time, then Git (6) and the gate (8), which need no agent.
const AGENT_ROWS=[11,12,13,14,15,16];
const isAgent=i=>i>10;
function rowTexts(i){
 return isAgent(i)?['Agent '+(i-10),'Agent '+(i-10)]:i===6?[T('Git merge','Merge Git'),'Git']:[T('Remote gate','Gate distant'),T('Gate','Gate ext.')]
}
const rowName=i=>rowTexts(i)[0];
const edgeLabel=e=>({
 gate_to_fix:T('Failed gate to fix','Gate rouge vers correction'),
 approval_to_run:T('Answer from François to next step','Réponse de François vers la suite'),
 scope_release:T('Recorded file-scope contention released','Contention de fichiers observée puis levée'),
 passed_to_merge:T('Passed gate to merge','Gate vert vers merge'),
 publish_to_review:T('Publication to review','Publication vers revue'),
 review_to_gate:T('Passed review to gate','Revue verte vers gate'),
 review_to_fix:T('Failed review to fix','Revue rouge vers correction'),
 handoff:T('Recorded handoff','Passage de relais observé')
}[e.kind]||T('Recorded handoff','Passage de relais observé'));
const resultLabel=r=>isOffer(r)?(r.open?T('Awaiting confirmation','En attente de confirmation'):T('Ended without confirmation','Terminé sans confirmation')):({in_progress:T('Open at cutoff','Ouvert à la coupure'),merged:T('Merged','Mergé'),failed:T('Failed','Échec'),passed:T('Passed','Réussi'),done:T('Done','Terminé'),blocked:T('Sent back','Renvoyé'),ended:T('Ended · outcome unknown','Terminé · résultat inconnu')}[insightOf(r).answer||r.result]||T('Unknown','Inconnu'));
const svg=$('timeline'),overlay=$('laneOverlay'),tip=$('tooltip'),sc=$('traceScroll');
const dateFormats=new Map();
function formatter(kind,options){const key=lang+':'+kind;if(!dateFormats.has(key))dateFormats.set(key,new Intl.DateTimeFormat(lang==='fr'?'fr-FR':'en-GB',{timeZone:'Europe/Paris',...options}));return dateFormats.get(key)}
const fmtClock=ms=>formatter('clock',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(ms);
const fmt=ms=>typeof start==='number'&&typeof end==='number'&&end-start>DAY?fmtDate(ms):fmtClock(ms);
const short=ms=>fmtClock(ms).slice(0,5);
const dur=ms=>{let sec=Math.max(0,Math.round(ms/1000)),m=Math.floor(sec/60),s=sec%60,h=Math.floor(m/60);return h?h+' h '+String(m%60).padStart(2,'0')+' min':m?m+' min '+String(s).padStart(2,'0')+' s':s+' s'};
let D,start,end,cursor=null,selected=null,selectedEdge=null,pipeline=null,pinned=true,timeZoom=1,layout=null,drag=null,pinchGesture=null,touchTrack=null,suppressClickUntil=0;
const HOUR=3600000,DAY=24*HOUR,WEEK=7*DAY,MAX_CHART_WIDTH=32768;
let followLatest=HOUR,refreshStatus='snapshot',refreshBusy=false,pendingData=null,pendingFeedSource=null,pendingInsights=null,activeFeedSource='hourly',fastAvailable=false,refreshTimer=null,lastScrollAt=0,inspection=null;

const clip=(a,b,from=start,to=end)=>Math.max(0,Math.min(to,b)-Math.max(from,a));
const slot=r=>r.role==='gate'?8:r.role==='francois'?0:D.rowOf.get(r.key);
const pipelineInfo=r=>D.pipelinesByAlias?.get(r.pipeline)||D.pipelines.find(p=>p.alias===r.pipeline);
const runName=r=>{if(r.daily)return T('Daily main qualification','Qualification quotidienne de main');let p=pipelineInfo(r);return p?([p.ticket,p.pr?'#'+p.pr:null].filter(Boolean).join(' · ')||r.pipeline):r.pipeline};
const pipelineKey=r=>r.pipeline;
const hasPipeline=(r,key)=>r.pipeline===key||r.relatedPipelines?.includes(key);
const pipelineMatches=r=>!pipeline||hasPipeline(r,pipeline);
const svgGeometry=new WeakMap();
const node=(tag,attrs={},txt)=>{let n=document.createElementNS(NS,tag);svgGeometry.set(n,{tag,attrs});for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(txt!==undefined)n.textContent=txt;return n};
const append=(tag,attrs,txt)=>{let n=node(tag,attrs,txt);svg.append(n);return n};
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const scrollMax=()=>Math.max(0,sc.scrollWidth-sc.clientWidth);
function chartWidth(viewport=sc.clientWidth||810){
 const small=viewport<650,L=Math.min(small?92:136,Math.max(1,viewport-40)),R=small?14:24,base=Math.max(1,viewport-L-R);
 return {viewport,small,L,R,base}
}
function maxTimeZoom(viewport=sc.clientWidth||810){
 const {L,R,base}=chartWidth(viewport);
 return Math.max(1,Math.min(128,(MAX_CHART_WIDTH-L-R)/base))
}
const shownRows=()=>[...AGENT_ROWS,6,...($('gate').checked?[8]:[])];
function computeLayout(){const {viewport,small,L,R,base}=chartWidth();timeZoom=clamp(timeZoom,1,maxTimeZoom(viewport));let P=base*timeZoom,top=46,row=small?45:50,lanes=shownRows(),H=top+row*(lanes.length+1)+34+(lanes.includes(8)?52:0);return {viewport,L,R,P,W:L+P+R,H,top,row,lanes}}
function timeX(t){return layout.L+(t-start)/(end-start)*layout.P}
function timeAtX(x){return clamp(start+(x-layout.L)/layout.P*(end-start),start,end)}
function resetView(){
 // A preset/Fit is an explicit reset, including an interrupted pinch preview.
 if(pinchGesture){if(pinchGesture.frame!==null&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(pinchGesture.frame);pinchGesture=null;touchTrack=null}
 timeZoom=1;sc.scrollLeft=0;render();sc.scrollLeft=0;updateScrollControl()
}
function range(a,b,follow=false){followLatest=follow?b-a:0;const span=Math.min(D.end-D.start,Math.max(60000,b-a));a=clamp(a,D.start,D.end-span);start=a;end=a+span;resetView()}
function shiftPeriod(frac){const span=end-start;range(start+span*frac,end+span*frac)}
function pan(frac){sc.scrollLeft=clamp(sc.scrollLeft+layout.viewport*frac,0,scrollMax());updateScrollControl()}
function fit(){resetView()}
function zoomTo(factor,localX){if(!layout)return;let x=localX??(layout.L+Math.max(1,layout.viewport-layout.L)/2);x=clamp(x,pinned?layout.L:0,layout.viewport);let at=timeAtX(sc.scrollLeft+x);let next=clamp(timeZoom*factor,1,maxTimeZoom());if(Math.abs(next-timeZoom)<1e-8)return;timeZoom=next;render();sc.scrollLeft=clamp(timeX(at)-x,0,scrollMax());updateScrollControl()}
function sync(){let h=D.end-D.start;$('start').max=$('end').max=Math.ceil(h/1000);$('start').value=Math.round((start-D.start)/1000);$('end').value=Math.round((end-D.start)/1000);$('from').textContent=fmtDate(start);$('to').textContent=fmtDate(end);for(let [id,span] of [['h1',HOUR],['h6',6*HOUR],['h24',DAY],['all',WEEK]]){$(id).classList.toggle('selected',Math.abs(end-D.end)<1000&&Math.abs(start-Math.max(D.start,D.end-span))<1000)}$('fit').classList.toggle('selected',timeZoom===1);$('zout').disabled=timeZoom<=1;$('zin').disabled=timeZoom>=maxTimeZoom()-1e-8;$('pipeline').value=pipeline||'';$('clear').disabled=!pipeline&&!selectedEdge}
function series(i){return D.runsByRow[i]||[]}
// Unknown is explicit lack of evidence, never empty. Merge coverage gaps
// per lane and subtract them from every recorded occupancy interval.
function unknownFor(i){return D.unknownByRow[i]||[]}
function intervalsMinus(a,b,items){
 let out=[],x=a,lo=0,hi=items.length;while(lo<hi){const mid=(lo+hi)>>1;if(items[mid].end<=a)lo=mid+1;else hi=mid}for(let j=lo;j<items.length;j++){let u=items[j];if(u.end<=x)continue;if(u.start>=b)break;if(u.start>x)out.push([x,Math.min(u.start,b)]);x=Math.max(x,u.end);if(x>=b)break}
 if(x<b)out.push([x,b]);return out;
}
// The loop gives each agent a place, which is its row. A run from before the places takes the first row that is free.
// Runs beyond the last row would share the height of a row.
function assignRows(runs){
 const rowOf=new Map(),until={},placed={};
 for(const r of runs)if(r.place)(placed[AGENT_ROWS[r.place-1]]??=[]).push(r);
 const isFree=(i,r)=>(until[i]??0)<=r.takenAt&&!placed[i]?.some(p=>p.takenAt<r.end&&p.end>r.takenAt);
 for(const r of [...runs].sort((a,b)=>a.takenAt-b.takenAt)){
  const row=r.role==='gate'?8:r.role==='merge'?6:r.place?AGENT_ROWS[r.place-1]:AGENT_ROWS.find(i=>isFree(i,r))??AGENT_ROWS.at(-1);
  rowOf.set(r.key,row);until[row]=Math.max(until[row]??0,r.end)
 }
 return rowOf
}
function assignTracks(runs){
 const tracks=new Map();let group=[],free=[],until=-Infinity;
 const close=()=>{for(const [key,at] of group)tracks.set(key,{at,of:free.length});group=[];free=[]};
 for(const r of runs){
  if(r.takenAt>=until)close();
  let at=free.findIndex(t=>t<=r.takenAt);if(at<0)at=free.length;
  free[at]=r.end;group.push([r.key,at]);until=Math.max(until,r.end)
 }
 close();return tracks
}
// A run holds its place from its reservation to its reported end. `runningAt` is only the time at which the coordinator
// reported the start, in a batch. The real times are `began` and `ended`, which the agent gives with its result.
const isExact=r=>r.began!==undefined;
// The coordinator saw both lifecycle boundaries, but neither proves exact work.
const isObserved=r=>!isExact(r)&&r.observedStart!==undefined;
/** Git and the gate are no agents: the journal has their exact times. */
const isTimed=r=>isExact(r)||!isAgent(slot(r));
// Only evidence that survives a silent journal interval may overrule a gap.
// A coordinator-observed lifecycle is still an upper bound, not exact work.
function witnessedSpan(r,cutoff,bench){
 const span=isExact(r)?(bench?[r.began,r.ended]:[r.takenAt,r.end]):isObserved(r)?[r.observedStart,r.observedEnd]:r.role==='gate'&&r.runningAt!==undefined&&['passed','failed'].includes(r.result)?[r.runningAt,r.end]:null;
 if(!span)return [];
 const end=Math.min(span[1],cutoff);return end>span[0]?[{start:span[0],end}]:[];
}
function subtractWitnesses(gaps,runs,cutoff,bench=false){
 const sure=joined(runs.flatMap(r=>witnessedSpan(r,cutoff,bench)));
 return gaps.flatMap(u=>intervalsMinus(u.start,u.end,sure).map(([start,end])=>({start,end})));
}
// No running transition, exact times or terminal work outcome: only a reservation was observed.
// A generic end may also mean a missed transition, so do not claim that no work occurred.
const isOffer=r=>!['gate','merge','francois'].includes(r.role)&&!isExact(r)&&!isObserved(r)&&r.runningAt===undefined&&['ended','in_progress'].includes(r.result);
/** 'a' work (possibly an upper bound), 'w' before work, 'd' after work,
 * 'o' ended without confirmation, 'p' still awaiting confirmation. */
function partsFor(r,gaps=unknownFor(slot(r))){
 const pieces=r.role==='gate'&&r.runningAt!==undefined?[[r.takenAt,r.runningAt,'w'],[r.runningAt,r.end,'a']]:isOffer(r)?[[r.takenAt,r.end,r.open?'p':'o']]:isExact(r)?[[r.takenAt,r.began,'w'],[r.began,r.ended,'a'],[r.ended,r.end,'d']]:isObserved(r)?[[r.takenAt,r.observedStart,'w'],[r.observedStart,r.observedEnd,'a'],[r.observedEnd,r.end,'d']]:[[r.takenAt,r.end,'a']];
 return pieces.filter(([l,h])=>h>l).flatMap(([l,h,k])=>intervalsMinus(l,h,gaps).map(([a,b])=>[a,b,k]))
}
const isWork=([,,k])=>k==='a';
const isOfferPiece=([,,k])=>k==='o'||k==='p';
const pieceLabel=(r,k)=>r.daily&&k==='a'?T('Daily main qualification','Qualification quotidienne de main'):r.role==='gate'&&k==='w'?T('Gate waiting to start','Gate en attente de démarrage'):isObserved(r)?(k==='a'?taskLabel(r)+' · '+T('Observed lifecycle (work unknown)','Cycle observé (travail inconnu)'):k==='w'?T('Before observed launch','Avant le lancement observé'):T('After observed completion','Après la fin observée')):k==='a'?taskLabel(r):k==='o'?T('Reservation ended without a confirmed start','Réservation terminée sans démarrage confirmé'):k==='p'?T('Reservation awaiting confirmation','Réservation en attente de confirmation'):k==='w'?T('Task given, agent not started yet','Tâche donnée, agent pas encore démarré'):T('Agent done, result not handed in yet','Agent terminé, résultat pas encore transmis');
/** A share of the time at work. It is only a ceiling when some runs in it have no real times. */
const atMost=(m,text)=>(m.x>=1000?'≤ ':'')+text;
function metrics(i,from=start,to=end){return metricsOf(series(i),unknownFor(i),from,to)}
// A bench of the loop, which several agents can share: it is busy as soon as one of them works.
function benchMetrics(i){return metricsOf(D.runsByBench[i],D.unknownByBench[i],start,end)}
function metricsOf(runs,gaps,from,to){
 const events=[],tasks={};let a=0,x=0,w=0,o=0,u=0;
 for(const r of runs)if(r.end>from&&r.takenAt<to)for(const part of partsFor(r,gaps)){
  const [l,h]=part,lo=Math.max(l,from),hi=Math.min(h,to);if(hi<=lo)continue;
  const entry={r,rank:isWork(part)?(isTimed(r)?3:2):isOfferPiece(part)?0:1,task:taskOf(r)};
  events.push({at:lo,start:true,entry},{at:hi,start:false,entry})
 }
 // Attribute each row/bench instant to one state, preferring exact work over
 // estimated work, confirmed waiting over unresolved offers. Equal-ranked
 // overlapping work is shared across distinct task categories (not duplicated).
 events.sort((p,q)=>p.at-q.at);const active=new Set();let previous=from;
 for(const event of events){const n=event.at-previous;if(n>0&&active.size){
   const rank=Math.max(...[...active].map(e=>e.rank));
   if(rank>=2){
    a+=n;if(rank===2)x+=n;
    const categories=new Set([...active].filter(e=>e.rank===rank).map(e=>e.task));
    for(const k of categories)tasks[k]=(tasks[k]||0)+n/categories.size
   }else{w+=n;if(rank===0)o+=n}
  }
  if(event.start)active.add(event.entry);else active.delete(event.entry);previous=event.at
 }
 for(const gap of gaps)u+=clip(gap.start,gap.end,from,to);
 return {a,x,w,o,u,e:Math.max(0,to-from-a-w-u),tasks}
}
/** What the agents did between two times: work by task, waiting, free and unknown time, all added up. */
function agentTotals(from=start,to=end){
 const tasks={write:0,fix:0,review:0,planner:0},rows=AGENT_ROWS.map(i=>metrics(i,from,to)),sum=k=>rows.reduce((n,m)=>n+m[k],0);
 for(const m of rows)for(const [k,v] of Object.entries(m.tasks))tasks[k]+=v;
 const a=sum('a'),u=sum('u'),known=AGENT_ROWS.length*(to-from)-u;
 return {tasks,a,x:sum('x'),w:sum('w'),o:sum('o'),e:sum('e'),u,known}
}
function stateSummary(){
 const t=agentTotals(),count=AGENT_ROWS.length,some=t.known>=60000;
 $('util').textContent=some?atMost(t,dec((100*t.a/t.known).toFixed(0))+' %'):'—';
 $('atWork').textContent=some?atMost(t,dec((count*t.a/t.known).toFixed(1))+T(' of ',' sur ')+count):'—';
 $('activeTotal').textContent=atMost(t,dur(t.a));$('unknownTotal').textContent=dur(D.silent.reduce((n,u)=>n+clip(u.start,u.end),0));
 const all=count*(end-start);
 for(const [k,v] of Object.entries({...t.tasks,untimed:t.x,wait:t.w,offer:t.o,free:t.e,unknown:t.u}))$('share-'+k).textContent=dec((100*v/all).toFixed(0))+' %';
 let tbody=$('metrics');tbody.replaceChildren();let ms=end-start;
 for(let i of shownRows()){let m=metrics(i),tasks=m.tasks;
  const split=[...Object.keys(TASK_COLORS).map(k=>[tasks[k]||0,TASK_COLORS[k]]),[m.w-m.o,COL.w],[m.o,COL.o],[m.e,COL.e],[m.u,UNKNOWN_FILL]];
  let tr=document.createElement('tr');let cells=[rowName(i),null,atMost(m,dur(m.a)),dur(m.w),dur(m.e),dur(m.u),atMost(m,dec((100*m.a/ms).toFixed(1))+' %')];
  cells.forEach((v,j)=>{let td=document.createElement('td');if(j===1){const bar=document.createElement('div');bar.className='meter';for(const [t,color] of split){if(!t)continue;let el=document.createElement('i');el.style.width=(100*t/ms)+'%';el.style.background=color;bar.append(el)}td.append(bar)}else td.textContent=v;tr.append(td)});tbody.append(tr)
 }
 showInsights();showGates()
}
let gateChartState=null,gateSelection=null;
function gateOutcome(row){
 if(row.result==='in_progress')return T('Running','En cours');
 if(row.result==='failed')return T('Failed','Échec');
 if(row.result==='passed')return row.count===null?T('Passed, count unknown','Validé, nombre inconnu'):T('Passed','Validé');
 return T('Outcome unknown','Résultat inconnu');
}
function showGates(){
 if(gateChartState?.data===D&&gateChartState.from===start&&gateChartState.to===end&&gateChartState.lang===lang)return;
 const chart=$('gateChart'),oldScroll=chart.scrollLeft,keepScroll=gateChartState?.from===start&&gateChartState?.to===end;
 const atRight=oldScroll+chart.clientWidth>=chart.scrollWidth-8;
 gateChartState={data:D,from:start,to:end,lang};
 const rows=gateQualifications(D,start,end,INSIGHTS);
 chart.hidden=rows.length===0;
 if(!rows.length){
  $('gateSummary').textContent=T('No gate was recorded in this period.','Aucun gate enregistré dans cette période.');
  chart.replaceChildren();$('gateInfo').replaceChildren();gateSelection=null;return;
 }
 const passes=rows.filter(r=>r.result==='passed'),known=passes.filter(r=>r.count!==null&&!r.daily);
 const dailyPassed=passes.filter(r=>r.daily).length;
 const unique=new Set(known.flatMap(r=>r.prs)).size,validated=known.reduce((n,r)=>n+r.count,0);
 const failures=rows.filter(r=>r.result==='failed').length;
 const uncounted=rows.length-known.length-failures-dailyPassed;
 const confirmedMerges=new Set(passes.flatMap(r=>r.merged)).size;
 const linked=confirmedMerges?T(` · ${confirmedMerges} linked merges`,` · ${confirmedMerges} merges reliés`):'';
 const dailyLabel=dailyPassed?T(` · ${dailyPassed} daily main ${dailyPassed===1?'pass':'passes'}`,` · ${dailyPassed} qualification${dailyPassed===1?' quotidienne verte':'s quotidiennes vertes'}`):'';
 const dailyName=row=>row.daily?T('Daily main qualification · ','Qualification quotidienne de main · '):gateKindLabels(row)+' · ';
 const average=known.length?T(
  ' · '+dec((validated/known.length).toFixed(2))+' PRs / counted pass',
  ' · '+dec((validated/known.length).toFixed(2))+' PR / gate vert compté'):'';

 $('gateSummary').textContent=T(
  `${known.length} passed with known counts · ${validated} PR qualifications (${unique} distinct PRs) · ${failures} failed · ${uncounted} open or unknown`,
  `${known.length} gates verts avec décompte · ${validated} validations de PR (${unique} PR distinctes) · ${failures} échecs · ${uncounted} en cours ou inconnus`)+average+linked+dailyLabel;
 const peak=Math.max(1,...known.map(r=>r.count));
 const focusKey=document.activeElement?.dataset.gateKey;
 const choose=row=>{
  gateSelection=row.key;
  for(const b of chart.children)b.setAttribute('aria-pressed',String(b.dataset.gateKey===row.key));
  const info=$('gateInfo');
  const summary=el('p',fmtDate(row.at)+' · '+dailyName(row)+gateOutcome(row)+(row.count===null||row.daily?'':T(` · ${row.count} PRs qualified`,` · ${row.count} PR validées`)));
  info.replaceChildren(summary);
  if(row.merged.length)info.append(el('p',T('Merges linked by the journal: ','Merges reliés par le journal : ')+row.merged.map(pr=>'#'+pr).join(', ')));
  if(row.prs.length){
   const links=el('p',row.result==='passed'?T('Included: ','Incluses : '):T('Attempted: ','Tentées : '));
   for(const pr of row.prs){
    const link=el('a','#'+pr);link.href=prURL(pr);link.target='_blank';link.rel='noopener noreferrer';
    if(row.repeated.includes(pr))link.append(T(' (repeat)',' (déjà validée)'));
    links.append(link);
   }
   info.append(links);
  }
 };
 const fragment=document.createDocumentFragment();
 for(const row of rows){
  const button=el('button');button.type='button';button.className='gate-column';button.dataset.gateKey=row.key;
  const status=row.result==='failed'?'failed':row.result==='in_progress'?'open':row.count===null?'unknown':'passed';
  button.classList.add('is-'+status);
  const number=el('strong',row.count===null?'?':String(row.count)),track=el('span'),fill=el('span');
  track.className='gate-track';fill.className='gate-fill';
  if(status==='passed'){
   const repeated=el('span');repeated.className='gate-repeat';repeated.style.height=(100*row.repeated.length/peak)+'%';
   fill.style.height=(100*(row.count-row.repeated.length)/peak)+'%';track.append(repeated);
  }
  track.append(fill);track.setAttribute('aria-hidden','true');
  button.append(number,track,el('small',short(row.at)));
  button.setAttribute('aria-label',fmtDate(row.at)+' · '+dailyName(row)+gateOutcome(row)+(row.count===null||row.daily?'':T(` · ${row.count} PRs qualified`,` · ${row.count} PR validées`)));
  button.onclick=()=>choose(row);fragment.append(button);
 }
 chart.replaceChildren(fragment);
 const retained=rows.find(r=>r.key===gateSelection);
 choose(retained||rows.at(-1));
 if(keepScroll&&!atRight)chart.scrollLeft=oldScroll;else chart.scrollLeft=chart.scrollWidth;
 if(focusKey)[...chart.children].find(b=>b.dataset.gateKey===focusKey)?.focus({preventScroll:true});
}
// Lane labels describe the chart viewport, not the entire selected period.
// Track both copies so scroll and pinch previews update in place (without rebuilding SVG).
const visibleLabels=[];
function visibleWindow(){return [timeAtX(sc.scrollLeft+(pinned?layout.L:0)),timeAtX(sc.scrollLeft+sc.clientWidth)]}
function updateVisibleLabels(a,b){
 const span=b-a,values=new Map();
 for(const [i,label] of visibleLabels){if(!values.has(i)){const m=metrics(i,a,b);const share=clamp(100*m.a/span,0,100).toFixed(0)+' %';
  // On a phone the column has no room for both the sign and the word.
  values.set(i,span>0?atMost(m,share)+(m.x>=1000&&layout.L<100?'':' '+T('busy','occupé')):'—')}label.textContent=values.get(i)}
}
function drawLabel(host,i,y){let [full,brief]=rowTexts(i),label=node('text',{x:8,y:y+14,class:'tracklabel','aria-label':full},brief),metric=node('text',{x:8,y:y+31,class:'trackmetric'});label.append(node('title',{},full));host.append(label,metric);visibleLabels.push([i,metric])}
// Draw on the same SVG/time axis as the gate blocks, including the pinch preview.
function drawGateLoadLabel(host,y,peak){
 host.append(node('text',{x:8,y:y+15,class:'tracklabel'},T('PRs in gate','PR en gate')),
  node('text',{x:8,y:y+32,class:'trackmetric'},'0–'+peak));
}
function drawGateLoad(y){
 const {L,P}=layout,rows=gateLoad(D,start,end,unknownFor(8));
 const peak=Math.max(1,...rows.map(r=>r.count??0)),bottom=y+45;
 const level=count=>bottom-count/peak*36;
 append('rect',{x:0,y,width:layout.W,height:52,fill:'#14222e','fill-opacity':.78});
 drawGateLoadLabel(svg,y,peak);
 for(const count of [0,peak]){
  const yy=level(count);
  append('line',{x1:L,y1:yy,x2:L+P,y2:yy,stroke:'#354351','stroke-dasharray':'3 5','pointer-events':'none'});
 }
 let d='',previous=null;
 for(const r of rows){
  const x1=timeX(r.start),x2=timeX(r.end);
  if(r.count===null){
   append('line',{x1,y1:bottom,x2,y2:bottom,stroke:COL.u,'stroke-width':3,'stroke-dasharray':'3 4','pointer-events':'none','data-gate-load-unknown':''});
   previous=null;continue;
  }
  const yy=level(r.count);
  d+=(previous===null?'M':' L')+x1+' '+yy+' L'+x2+' '+yy;
  previous=r.count;
 }
 const path=append('path',{d:d.trim(),fill:'none',stroke:'#28ddd0','stroke-width':2.4,'stroke-linejoin':'round','pointer-events':'none','data-gate-load':'',
  'aria-label':T('PRs being tested in the gate over time, scale 0 to ','PR testées dans le gate au fil du temps, échelle de 0 à ')+peak});
 path.append(node('title',{},T('PRs being tested (including failed attempts); purple gaps: unknown','PR en cours de test (échecs inclus) ; pointillés violets : inconnu')));
 return peak;
}
function render(){
  if(pinchGesture)return; // Preserve original TouchEvent target until fingers lift.
  svg.removeAttribute('preserveAspectRatio');
  layout=computeLayout();sync();stateSummary();svg.replaceChildren();visibleLabels.length=0;
  const {W,L,P,H,top,row,lanes}=layout,Y=i=>top+(i===0?0:lanes.indexOf(i)+1)*row+5,barH=Math.min(34,row-6);
  svg.setAttribute('viewBox','0 0 '+W+' '+H);svg.style.width=W+'px';svg.style.height=H+'px';svg.style.aspectRatio='auto';
  append('title',{id:'graphTitle'},T('Timeline from ','Frise des agents de ')+fmt(start)+' – '+fmt(end));
  let defs=append('defs'),marker=node('marker',{id:'head',markerWidth:6,markerHeight:6,refX:4,refY:3,orient:'auto',markerUnits:'strokeWidth'});marker.append(node('path',{d:'M0 0 L6 3 L0 6 Z',fill:'#8ad6f1'}));defs.append(marker);
  const hatch=node('pattern',{id:'unknownFill',width:8,height:8,patternUnits:'userSpaceOnUse',patternTransform:'rotate(45)'});hatch.append(node('rect',{width:8,height:8,fill:'#6d4a86'}),node('rect',{width:4,height:8,fill:COL.u}));defs.append(hatch);
  for(const [task,color] of Object.entries(TASK_COLORS)){const p=node('pattern',{id:'untimed-'+task,width:7,height:7,patternUnits:'userSpaceOnUse',patternTransform:'rotate(45)'});p.append(node('rect',{width:7,height:7,fill:color}),node('rect',{width:2,height:7,fill:UNTIMED_STRIPE,'fill-opacity':.55}));const observed=node('pattern',{id:'observed-'+task,width:7,height:7,patternUnits:'userSpaceOnUse'});observed.append(node('rect',{width:7,height:7,fill:color}),node('circle',{cx:3.5,cy:3.5,r:1.6,fill:UNTIMED_STRIPE,'fill-opacity':.6}));defs.append(p,observed)}
  const longPeriod=end-start>DAY,tickOptions=[1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,900000,1800000,HOUR,2*HOUR,3*HOUR,6*HOUR,12*HOUR,DAY,2*DAY,3*DAY,7*DAY];
  const step=tickOptions.find(t=>(end-start)/t<=Math.max(2,Math.min(450,P/(longPeriod?112:76))))||WEEK;
  const tickLabel=t=>longPeriod?formatter(step<DAY?'day-clock':'weekday',{day:'2-digit',month:'2-digit',...(step<DAY?{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{weekday:'short'})}).format(t):step<60000?fmtClock(t):short(t);
  append('rect',{x:0,y:0,width:W,height:H,fill:'#111a24'});append('text',{x:8,y:25,class:'trackheader'},'AGENTS');
  for(let t=Math.ceil(start/step)*step;t<=end;t+=step){let x=timeX(t);append('line',{x1:x,y1:36,x2:x,y2:H-20,stroke:'#354351','stroke-dasharray':'3 5'});append('text',{x,y:29,'text-anchor':x>W-50?'end':'middle',class:'axis'},tickLabel(t))}
  for(const i of lanes){let y=Y(i);append('rect',{x:0,y:y-5,width:W,height:row,fill:lanes.indexOf(i)%2?'#192430':'#151f29','fill-opacity':.6});drawLabel(svg,i,y);let bg=append('rect',{x:L,y:y+1,width:P,height:barH,rx:4,fill:COL.e,class:'empty',tabindex:'0','aria-label':rowName(i)+' · '+T('free','libre')});bg.addEventListener('click',ev=>{if(drag?.moved||Date.now()<suppressClickUntil)return;ev.stopPropagation();selectEmpty(i,pointTime(ev),ev)})}
  for(let t=Math.ceil(start/step)*step;t<=end;t+=step){let x=timeX(t);append('line',{x1:x,y1:top,x2:x,y2:H-30,stroke:'#9baabc','stroke-opacity':.16,'pointer-events':'none'})}
  drawInsights(Y,barH,lanes,W,row);
  for(const i of lanes)for(let u of unknownFor(i)){
   const a=Math.max(start,u.start),b=Math.min(end,u.end);if(b<=a)continue;
   const hit=append('rect',{x:timeX(a),y:Y(i)+1,width:Math.max(1,timeX(b)-timeX(a)),height:barH,rx:2,fill:'url(#unknownFill)',class:'unknown',tabindex:'0',role:'button','aria-label':rowName(i)+' · '+T('Unknown coverage','Couverture inconnue')+' '+fmt(a)+'–'+fmt(b)});
   hit.append(node('title',{},T('No journal coverage','Pas de couverture du journal')+' · '+dur(b-a)));
   hit.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil){ev.stopPropagation();selectUnknown(i,pointTime(ev),ev)}});
   hit.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();selectUnknown(i,a)}});
  }
  const lookup=new Map(D.runs.map(r=>[r.key,r]));for(const w of INSIGHTS.waits)lookup.set(w.key,waitAsRun(w));
  const visibleCount=D.runs.reduce((n,r)=>n+(r.end>start&&r.takenAt<end&&lanes.includes(slot(r))?1:0),0);
  // Very long periods have thousands of subpixel intervals: keep their
  // geometry exact but batch them by lane/state into a handful of SVG paths.
  // Highlighted pipelines retain individual accessible interactive blocks.
  const dense=visibleCount>300&&P/visibleCount<24,compactGroups=new Map(),workAnchors=new Map(),everyArrow=$('dep').checked;
  $('overviewStatus').textContent=dense?T('Dense overview: short blocks are compacted; select a pipeline or narrow the period to inspect individual dependencies.','Vue dense : les blocs courts sont regroupés ; sélectionne un pipeline ou réduis la période pour inspecter les dépendances individuelles.'):'';
  for(let r of D.runs){
    let i=slot(r);if(!lanes.includes(i))continue;
    let parts=partsFor(r);
    const track=D.tracks.get(r.key),trackY=Y(i)+1+track.at*barH/track.of,trackH=barH/track.of-(track.of>1?1:0);
    // Use the same covered work pieces and track geometry as the visible bars.
    // Reservations and pre/post-work waiting are not dependency anchors.
    if(everyArrow||pipeline){
     const work=parts.filter(isWork);
     if(work.length)workAnchors.set(r.key,{start:work[0][0],end:work.at(-1)[1],top:trackY,bottom:trackY+trackH});
    }
    for(let [a,b,k] of parts){
      // A place that waits is drawn thinner, so that it never looks like work.
      const runH=k==='a'?trackH:isOfferPiece([a,b,k])?trackH*.22:trackH*.4,barY=trackY+(trackH-runH)/2;
      let l=Math.max(a,start),h=Math.min(b,end);if(h<=l)continue;
      let x=timeX(l),width=Math.max(1,timeX(h)-x),state=pieceLabel(r,k),color=fillOf(r,k);
      let dim=pipeline&&!pipelineMatches(r),sel=selected?.key===r.key&&selected?.state===k,klass='bar'+(dim?' dimmed':pipeline?' pipeline':'');
      if(dense&&width<8&&(!pipeline||dim)){
       const key=i+'|'+color+'|'+(dim?1:0),group=compactGroups.get(key)||{i,color,dim,paths:[]};
       const right=timeX(h);group.paths.push('M'+x+' '+barY+' L'+right+' '+barY+' L'+right+' '+(barY+runH)+' L'+x+' '+(barY+runH)+' Z');compactGroups.set(key,group);continue
      }
      let rect=append('rect',{x,y:barY,width,height:runH,rx:Math.min(3,width/2),fill:color,class:klass,stroke:sel?'#fff':(r.result==='failed'&&k==='a'?'#ff8088':'#203847'),'stroke-width':sel?2:1,tabindex:'0',role:'button','aria-label':state+' '+runName(r)+' '+fmt(a)+' — '+fmt(b),'data-run':r.key,'data-state':k,'aria-pressed':String(!!sel),'data-pipeline':pipelineKey(r)});
      rect.append(node('title',{},state+' · '+runName(r)+' · '+dur(b-a)));
      rect.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil){ev.stopPropagation();activateRun(r,k,a,b,false,ev)}});
      rect.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();if(!ev.repeat)activateRun(r,k,a,b,true)}});
      rect.addEventListener('pointerenter',ev=>{if(ev.pointerType!=='touch')showTip(ev,state+' · '+runName(r)+'\n'+fmt(a)+' — '+fmt(b)+' · '+dur(b-a))});
      rect.addEventListener('pointermove',ev=>{if(ev.pointerType!=='touch')placeTip(ev)});rect.addEventListener('pointerleave',hideTip);
      if(width>38&&runH>=12){let p=pipelineInfo(r),txt=r.daily?T('Daily main','Main quotidien'):!p?.pr&&!p?.ticket?taskLabel(r):width>=110?runName(r):p.pr?'#'+p.pr:p.ticket;if(r.role==='gate'&&!r.daily&&k==='a'&&(txt+' · '+gateBadge(r)).length*7+10<=width)txt+=' · '+gateBadge(r);append('text',{x:x+width/2,y:barY+runH/2+(track.of>1?4:barH*.09),'text-anchor':'middle','data-base-width':width,class:'barlabel'+(dim?' dimmed':'')},txt.length*7+10<=width?txt:'')}
    }
  }
  for(const g of compactGroups.values()){
   const p=append('path',{d:g.paths.join(' '),fill:g.color,opacity:g.dim?.23:1,class:'compact-block','aria-label':rowName(g.i)+' · '+T('Compact recorded blocks','Blocs enregistrés regroupés')});
   p.addEventListener('click',ev=>{
    if(drag?.moved||Date.now()<suppressClickUntil)return;ev.stopPropagation();const t=pointTime(ev);
    for(const r of series(g.i)){const part=partsFor(r).find(([a,b,k])=>fillOf(r,k)===g.color&&a<=t&&t<b);if(part){activateRun(r,part[2],part[0],part[1],false,ev);return}}
    selectEmpty(g.i,t,ev)
   })
  }
  if(everyArrow||pipeline){
    // Unlike an agent's waiting segment, François's answer is an explicit
    // causal source in the insight feed. Keep that handoff and its timing.
    const anchor=r=>r.role==='francois'?{start:r.takenAt,end:r.end,top:Y(0)+3,bottom:Y(0)+barH+1}:workAnchors.get(r.key);
    for(let e of allEdges()){
      let a=lookup.get(e.from),b=lookup.get(e.to);if(!a||!b||!a.pipeline||!([0,...lanes].includes(slot(a)))||!([0,...lanes].includes(slot(b))))continue;
      if((dense||!everyArrow)&&(!pipeline||!pipelineMatches(a)&&!pipelineMatches(b)))continue;
      const from=anchor(a),to=anchor(b);
      if(!from||!to||from.end<=start||to.start>=end)continue;
      let x1=clamp(timeX(from.end),L,L+P),x2=clamp(timeX(to.start),L,L+P),y1=from.bottom,y2=to.top,mid=(x1+x2)/2;
      let d=Math.abs(y1-y2)<4?'M'+x1+' '+y1+' Q'+mid+' '+(y1+16)+' '+x2+' '+y2:'M'+x1+' '+y1+' C'+mid+' '+y1+' '+mid+' '+y2+' '+x2+' '+y2;
      const dim=pipeline&&!pipelineMatches(a)&&!pipelineMatches(b),sel=selectedEdge===e;
      let n=append('path',{d,class:'arrow'+(dim?' dimmed':'')+(sel?' selected':''),'marker-end':'url(#head)','stroke-width':sel?3:1.6});n.append(node('title',{},edgeLabel(e)));
      let hit=append('path',{d,class:'arrow-hit',tabindex:'0',role:'button','aria-label':T('Dependency: ','Dépendance : ')+edgeLabel(e)+' '+runName(a)+' → '+runName(b)});
      hit.append(node('title',{},edgeLabel(e)));hit.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil){ev.stopPropagation();selectDependency(e,a,b)}});hit.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();selectDependency(e,a,b)}});
      hit.addEventListener('pointerenter',ev=>{if(ev.pointerType!=='touch')showTip(ev,edgeLabel(e)+'\n'+runName(a)+' → '+runName(b))});hit.addEventListener('pointerleave',hideTip)
    }
  }
  const gateLoadY=top+row*(lanes.length+1),gateLoadPeak=lanes.includes(8)?drawGateLoad(gateLoadY):null;
  $('gateLoadNote').hidden=gateLoadPeak===null;
  if(cursor!==null&&cursor>=start&&cursor<=end){let x=timeX(cursor);append('line',{x1:x,y1:38,x2:x,y2:H-16,stroke:'#fff','stroke-width':1.4,'stroke-dasharray':'5 3','pointer-events':'none'});append('text',{x:clamp(x,L+45,W-50),y:H-7,'text-anchor':'middle',class:'axis'},fmt(cursor))}
  append('line',{x1:L,y1:36,x2:L,y2:H-24,stroke:'#708799','stroke-width':1});
  overlay.setAttribute('viewBox','0 0 '+L+' '+H);overlay.replaceChildren();overlay.append(node('rect',{x:0,y:0,width:L,height:H,fill:'#111a24'}),node('text',{x:8,y:25,class:'trackheader'},'AGENTS'));drawHisLabel(overlay,Y(0),L,row);for(const i of lanes){let y=Y(i);overlay.append(node('rect',{x:0,y:y-5,width:L,height:row,fill:lanes.indexOf(i)%2?'#192430':'#151f29'}));drawLabel(overlay,i,y)}
  if(gateLoadPeak!==null){overlay.append(node('rect',{x:0,y:gateLoadY,width:L,height:52,fill:'#14222e'}));drawGateLoadLabel(overlay,gateLoadY,gateLoadPeak)}
  syncOverlay();updateScrollControl()
}
function pointTime(ev){let b=svg.getBoundingClientRect();return timeAtX((ev.clientX-b.left)*layout.W/b.width)}
function showTip(ev,txt){tip.textContent=txt;tip.style.whiteSpace='pre-line';tip.classList.add('show');placeTip(ev)}
function placeTip(ev){tip.style.left=Math.max(6,Math.min(innerWidth-tip.offsetWidth-8,ev.clientX+10))+'px';tip.style.top=Math.max(6,Math.min(innerHeight-tip.offsetHeight-8,ev.clientY+15))+'px'}
function hideTip(){tip.classList.remove('show')}
function el(tag,txt){let e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;return e}
function addDL(dl,k,v){let dd=el('dd');if(typeof v==='string')dd.textContent=v;else dd.append(v);dl.append(el('dt',k),dd)}
function link(text,href){let e=el('a',text);e.href=href;e.target='_blank';e.rel='noopener';return e}
function addPipelineLinks(dl,r,prefix=''){let p=pipelineInfo(r);if(!p)return;if(p.prUrl)addDL(dl,prefix+'PR',link('#'+p.pr,p.prUrl));if(p.ticketUrl)addDL(dl,prefix+T('Ticket','Ticket'),link(p.ticket,p.ticketUrl));}

function openDialog(title){$('dialogTitle').textContent=title;const dst=$('dialogBody');dst.replaceChildren(...Array.from($('detailBody').childNodes).map(x=>x.cloneNode(true)));const dialog=$('ticketDialog');if(!dialog.open){if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','')}hideTip()}
function defaultDetail(){ $('detailBody').replaceChildren(el('p',T('Select a block to highlight the whole pipeline. Select the same block again to open details. Select an arrow to inspect the observed handoff.','Sélectionne un bloc pour mettre en évidence tout son pipeline. Sélectionne le même bloc une deuxième fois pour ouvrir son détail. Sélectionne une flèche pour inspecter le passage de relais observé.'))) }
// One activation selects the complete pipeline. A second activation of the
// exact same run and state opens its details; there is no timing window.
function activateRun(r,k,a,b,keyboard=false,ev){
 if(selected?.key===r.key&&selected?.state===k){openDialog(T('Block details','Détail du bloc'));return}
 selectRun(r,k,a,b);if(k!=='a'&&ev)showTip(ev,waitText(r,k,a,b));
 if(keyboard){const target=Array.from(svg.children).find(n=>svgGeometry.get(n)?.attrs?.['data-run']===r.key&&svgGeometry.get(n)?.attrs?.['data-state']===k);target?.focus?.({preventScroll:true})}
}
function selectRun(r,k,a,b){
 inspection={kind:'run',at:a};cursor=clamp(a,start,end);selected={key:r.key,state:k};selectedEdge=null;pipeline=pipeline&&hasPipeline(r,pipeline)?pipeline:pipelineKey(r);let body=$('detailBody');body.replaceChildren(el('p',pieceLabel(r,k)+' · '+runName(r)));
 const known=isTimed(r),bounded=isObserved(r);
 let dl=el('dl');addDL(dl,'Pipeline',runName({pipeline}));addPipelineLinks(dl,{pipeline});if(r.pipeline!==pipeline)addPipelineLinks(dl,r,T('Grouped gate · ','Gate groupé · '));for(let alias of r.relatedPipelines||[]){if(alias===pipeline)continue;const info=D.pipelines.find(p=>p.alias===alias);if(info)addPipelineLinks(dl,{pipeline:alias},T('Grouped gate · ','Gate groupé · '))}addDL(dl,T('Row','Ligne'),rowName(slot(r)));addDL(dl,T('Duration','Durée'),dur(b-a));addDL(dl,bounded?T('Interval start','Début de l’intervalle'):known?T('Start','Début'):T('Place taken','Place prise'),fmt(a));addDL(dl,isOffer(r)?(r.open?T('Last observation','Dernière observation'):T('Reservation ended','Fin de réservation')):bounded?T('Interval end','Fin de l’intervalle'):known||r.open?T('End','Fin'):T('Result received','Résultat reçu'),fmt(b)+(r.open?T(' (cutoff)',' (coupure)'):''));if(isExact(r)){if(k!=='a')addDL(dl,T('Task','Tâche'),labels[r.role]);addDL(dl,T('Agent at work','Agent au travail'),fmt(r.began)+' — '+fmt(r.ended));addDL(dl,T('Place held','Place occupée'),fmt(r.takenAt)+' — '+fmt(r.end))}else if(bounded){addDL(dl,T('Coordinator-observed lifecycle','Cycle observé par le coordinateur'),fmt(r.observedStart)+' — '+fmt(r.observedEnd));addDL(dl,T('Real working time','Temps de travail réel'),T('Unknown; observed elapsed duration is an upper bound','Inconnu ; la durée observée est une borne haute'));addDL(dl,T('Place held','Place occupée'),fmt(r.takenAt)+' — '+fmt(r.end))}else if(!known)addDL(dl,T('Real working time','Temps de travail réel'),isOffer(r)?T('No start or work confirmed; excluded from busy time','Aucun démarrage ni travail confirmé ; exclu du temps actif'):r.open?T('known when the agent hands in its result','connu quand l’agent rendra son résultat'):T('not given by the agent','pas donné par l’agent'));if(!isExact(r)&&r.runningAt!==undefined&&r.runningAt>r.takenAt)addDL(dl,T('Start reported','Départ signalé'),fmt(r.runningAt));addDL(dl,T('Outcome','Résultat'),resultLabel(r));if(whyLabel(r))addDL(dl,T('Reason','Raison'),whyLabel(r));
 for(let e of allEdges().filter(e=>e.from===r.key||e.to===r.key))addDL(dl,e.to===r.key?T('Follows','Suit'):T('Precedes','Précède'),edgeLabel(e));body.append(dl);body.append(el('p',T('Only identifiers and links are shared; timings from the historical event journal are rounded to the second. GitHub may require sign-in.','Seuls les identifiants et les liens sont partagés ; les horodatages du journal historique sont arrondis à la seconde. GitHub peut demander une connexion.')));showObservation(cursor);render()
}
function selectDependency(e,a,b,modal=true){
 inspection={kind:'edge'};selected=null;selectedEdge=e;pipeline=pipeline&&hasPipeline(b,pipeline)?pipeline:hasPipeline(b,a.pipeline)?a.pipeline:pipelineKey(b);cursor=clamp(b.takenAt,start,end);let body=$('detailBody');body.replaceChildren(el('p',edgeLabel(e)));
 let dl=el('dl');addDL(dl,T('Source event','Événement source'),taskLabel(a)+' · '+runName(a)+' · '+T('ended ','fin ')+fmt(a.end));addPipelineLinks(dl,a,T('Source ','Source '));addDL(dl,T('Destination event','Événement destination'),taskLabel(b)+' · '+runName(b)+' · '+T('reserved ','prise ')+fmt(b.takenAt));if(a.pipeline!==b.pipeline)addPipelineLinks(dl,b,T('Destination ','Destination '));addDL(dl,T('Observed delay','Délai observé'),dur(b.takenAt-a.end));body.append(dl);
 body.append(el('p',e.kind==='scope_release'?T('A file-scope waiting relationship was recorded before the next pipeline started.','Une attente de fichiers a été observée avant le démarrage du pipeline suivant.'):T('Two observed timestamps within the same pipeline establish this sequence; the delay is not proof of CPU causality.','Deux horodatages observés dans le même pipeline établissent cet enchaînement ; le délai ne prouve pas une causalité CPU.')));showObservation(cursor);render();if(modal)openDialog(T('Dependency details','Lien de dépendance'))
}
function selectPipeline(key){inspection=key?{kind:'pipeline'}:null;if(!key)cursor=end;pipeline=key||null;selected=null;selectedEdge=null;if(!pipeline){defaultDetail();render();return}
 let runs=D.runs.filter(pipelineMatches).sort((a,b)=>a.takenAt-b.takenAt);let body=$('detailBody');body.replaceChildren(el('p','Pipeline '+runName({pipeline})+' · '+runs.length+' '+T('recorded events','événements enregistrés')));let dl=el('dl');if(runs.length)addPipelineLinks(dl,{pipeline});for(let r of runs)addDL(dl,taskLabel(r),fmt(r.takenAt)+' — '+fmt(r.end)+' · '+resultLabel(r));body.append(dl);render()}
/** Why a row is free at a time, in a few lines shown where the person tapped: the panel with the details can be off the screen. */
function freeText(i,t){
 const before=series(i).filter(r=>r.end<=t).map(r=>r.end),after=series(i).filter(r=>r.takenAt>t).map(r=>r.takenAt),gaps=unknownFor(i);
 const a=Math.max(D.start,...before,...gaps.filter(u=>u.end<=t).map(u=>u.end)),b=Math.min(D.end,...after,...gaps.filter(u=>u.start>t).map(u=>u.start)),e=freeCause(i,t);
 const why=e?causeName(e.cause)+(e.by?' ('+e.by.join(', ')+')':''):isAgent(i)?T('no task for this agent','pas de tâche pour cet agent'):T('nothing to run','rien à lancer');
 return rowName(i)+' · '+T('free','libre')+' '+dur(b-a)+'\n'+fmt(a)+' — '+fmt(b)+'\n'+T('Cause at ','Cause à ')+short(t)+T(': ',' : ')+why
}
/** Why a place that is taken does no work, shown where the person tapped. */
const waitText=(r,k,a,b)=>rowName(slot(r))+' · '+(isOffer(r)?T('unconfirmed reservation','réservation non confirmée'):T('waiting','attente'))+' '+dur(b-a)+'\n'+fmt(a)+' — '+fmt(b)+'\n'+pieceLabel(r,k)+'\n'+taskLabel(r)+' · '+runName(r);
function selectEmpty(i,t,ev){if(unknownFor(i).some(u=>u.start<=t&&t<u.end)){selectUnknown(i,t,ev);return}
 // A waiting piece is thin: a tap just above or below it means the piece.
 for(const r of series(i)){const part=partsFor(r).find(p=>!isWork(p)&&p[0]<=t&&t<p[1]);if(part){activateRun(r,part[2],part[0],part[1],false,ev);return}}
 if(ev)showTip(ev,freeText(i,t));inspection={kind:'empty',bench:i,at:t};pipeline=null;selected=null;selectedEdge=null;cursor=t;let body=$('detailBody');body.replaceChildren(el('p',rowName(i)+' · '+T('Free at ','Libre à ')+fmt(t)),emptyDetail(i,t));showObservation(t);render()}
function selectUnknown(i,t,ev){if(ev)showTip(ev,rowName(i)+' · '+T('unknown','inconnu')+'\n'+T('The journal is silent here.','Le journal est muet ici.'));inspection={kind:'unknown',bench:i,at:t};pipeline=null;selected=null;selectedEdge=null;cursor=t;
 $('detailBody').replaceChildren(el('p',rowName(i)+' · '+T('Unknown at ','Inconnu à ')+fmt(t)),el('p',T('No reliable journal coverage for this interval; activity, waiting or idle cannot be determined.','Aucune couverture fiable du journal sur cet intervalle ; activité, attente et inactivité indéterminables.')));showObservation(t);render()
}
// The aggregate counts gave way to a cause for each empty period: see insights.js.
function showObservation(){}
// The graph owns two-finger pinch only. One-finger touchstart/move are passive in
// practice (no preventDefault), so the scrollport and page keep native movement.
function pinchMetrics(touches){
 const a=touches[0],b=touches[1],bounds=sc.getBoundingClientRect();
 return {distance:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)),
   midpoint:clamp((a.clientX+b.clientX)/2-bounds.left,pinned?layout.L:0,layout.viewport)};
}
function beginPinch(ev){
 if(ev.touches.length===1){const t=ev.touches[0];touchTrack={x:t.clientX,y:t.clientY,id:t.identifier};return}
 if(ev.touches.length!==2){if(ev.touches.length>2)finishPinch();return}
 if(pinchGesture)return;
 drag=null;hideTip();touchTrack=null;
 const m=pinchMetrics(ev.touches);pinchGesture={distance:m.distance,zoom:timeZoom,anchor:timeAtX(sc.scrollLeft+m.midpoint),base:{...layout},geometry:Array.from(svg.children,n=>({n,...svgGeometry.get(n)})),frame:null,pending:null};
 suppressClickUntil=Date.now()+1000;
 if(ev.cancelable)ev.preventDefault();
}
// Keep each original SVG child alive until the fingers lift. Replacing the
// actual TouchEvent target interrupts subsequent moves in Chromium. Move only
// time-axis coordinates, never scale the viewBox independently of CSS width.
function previewPinch(next,gesture){
 timeZoom=next;layout=computeLayout();
 const base=gesture.base,ratio=layout.P/base.P;
 const mapX=x=>layout.L+(x-base.L)*ratio;
 const set=(n,k,v)=>n.setAttribute(k,String(v));
 svg.style.width=layout.W+'px';
 svg.setAttribute('viewBox','0 0 '+layout.W+' '+layout.H);
 // In-place attribute updates retain browser hit targets, 1:1 glyph/stroke
 // dimensions and constant-height lanes. Existing ticks are thinned on zoom-out;
 // new tick density and precise clipped labels are rendered on release.
 let lastTick=-Infinity;
 for(const {n,tag,attrs:a} of gesture.geometry){
  if(!a)continue;
  if(tag==='rect'){
   const full=a.x===0&&a.width===base.W;
   if(full){set(n,'width',layout.W);continue}
   if(Number(a.x)>=base.L&&Number.isFinite(Number(a.width))){
    const width=Math.max(1,Number(a.width)*ratio);
    set(n,'x',mapX(Number(a.x)));set(n,'width',width);
    if(a.rx!==undefined)set(n,'rx',Math.min(Number(a.rx),width/2));
   }
  }else if(tag==='line'){
   if(Number(a.x1)>=base.L)set(n,'x1',mapX(Number(a.x1)));
   if(Number(a.x2)>=base.L)set(n,'x2',mapX(Number(a.x2)));
  }else if(tag==='text'&&Number(a.x)>=base.L){
   let x=mapX(Number(a.x));
   if(a.class==='axis'&&a.y===29){
    const visible=x-lastTick>=60;
    set(n,'visibility',visible?'visible':'hidden');if(visible)lastTick=x;
    set(n,'text-anchor',x>layout.W-50?'end':'middle')
   }else if(a.class==='axis'){x=clamp(x,layout.L+45,layout.W-50)}
   if(a.class?.startsWith('barlabel')&&ratio<1){
    const width=Number(a['data-base-width']||Infinity)*ratio;
    set(n,'visibility',width>=n.textContent.length*7+10?'visible':'hidden')
   }else if(a.class?.startsWith('barlabel'))set(n,'visibility','visible');
   set(n,'x',x);
  }else if(tag==='path'&&a.class==='compact-block'){
   // Filled compact geometry has no glyphs/strokes to stretch; one affine
   // transform preserves all exact intervals without rewriting thousands of points.
   set(n,'transform','translate('+layout.L+' 0) scale('+ratio+' 1) translate('+(-base.L)+' 0)');
  }else if(tag==='path'&&a.d){
   // Direct children are the dependency M/Q/C paths; the marker lives in defs.
   set(n,'d',a.d.replace(/(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s+(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/gi,(_,x,y)=>mapX(Number(x))+' '+y));
  }
 }
}
function applyPinchMove(gesture,m){
 if(pinchGesture!==gesture)return;
 const next=clamp(gesture.zoom*m.distance/gesture.distance,1,maxTimeZoom());
 if(Math.abs(timeZoom-next)>0.0001)previewPinch(next,gesture);
 sc.scrollLeft=clamp(timeX(gesture.anchor)-m.midpoint,0,scrollMax());updateScrollControl();
}
function flushPinch(gesture){
 if(gesture.frame!==null&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(gesture.frame);
 gesture.frame=null;const pending=gesture.pending;gesture.pending=null;if(pending)applyPinchMove(gesture,pending);
}
function movePinch(ev){
 if(ev.touches.length===1&&touchTrack){const t=ev.touches[0];if(Math.hypot(t.clientX-touchTrack.x,t.clientY-touchTrack.y)>8){touchTrack.moved=true;suppressClickUntil=Date.now()+350}}
 if(ev.touches.length!==2)return;
 if(!pinchGesture){beginPinch(ev);return}
 const m=pinchMetrics(ev.touches),gesture=pinchGesture;
 if(ev.cancelable)ev.preventDefault();
 gesture.pending=m;
 if(gesture.frame===null){
  if(typeof requestAnimationFrame==='function')gesture.frame=requestAnimationFrame(()=>flushPinch(gesture));
  else flushPinch(gesture);
 }
 suppressClickUntil=Date.now()+1000;
}
function finishPinch(ev){
 if(touchTrack?.moved)suppressClickUntil=Date.now()+350;touchTrack=null;
 if(pinchGesture&&(!ev||ev.type==='touchcancel'||ev.touches.length!==2)){
  flushPinch(pinchGesture);const scroll=sc.scrollLeft;pinchGesture=null;suppressClickUntil=Date.now()+350;
  render();sc.scrollLeft=clamp(scroll,0,scrollMax());updateScrollControl()
 }
 schedulePending()
}
function syncOverlay(){overlay.toggleAttribute('hidden',!pinned);if(layout){overlay.style.width=layout.L+'px';overlay.style.height=layout.H+'px'}}
function togglePin(){pinned=!pinned;const button=$('pinLabels');button.setAttribute('aria-pressed',String(pinned));button.setAttribute('aria-label',pinned?T('Unpin agents','Désépingler la colonne des agents'):T('Pin agents','Épingler la colonne des agents'));button.textContent=pinned?T('Agents pinned','Agents épinglés'):T('Pin agents','Épingler les agents');syncOverlay();updateScrollControl()}
function updateScrollControl(){
 const slider=$('scrollPosition'),max=scrollMax();slider.max=Math.round(max);slider.value=Math.round(sc.scrollLeft);$('scrollControl').classList.toggle('visible',max>1);$('scrollPercent').textContent=(max?Math.round(100*sc.scrollLeft/max):0)+' %';
 if(!layout)return;const [a,b]=visibleWindow(),per100=(end-start)/layout.P*100;updateVisibleLabels(a,b);
 const unit=per100>=60000?dec((per100/60000).toFixed(1))+' min':dec((per100/1000).toFixed(per100<10000?1:0))+' s';
 $('zoomReadout').textContent='×'+dec(timeZoom.toFixed(timeZoom===Math.round(timeZoom)?0:1))+' · '+unit+'/100 px · '+T('Visible: ','Visible : ')+fmt(a)+'–'+fmt(b)+' ('+dur(b-a)+') · '+T('Selected period: ','Période choisie : ')+dur(end-start);
 $('panBack').disabled=sc.scrollLeft<1;$('panForward').disabled=sc.scrollLeft>=max-1;syncOverlay()
}
// The bundled snapshot is a fallback. Only a strictly validated public feed
// can replace it; no partial or malformed data is installed.
const aliasRE=(prefix)=>new RegExp('^'+prefix+'(?:[0-9]{2}|[0-9a-f]{16})$');
const rolesAllowed=new Set(['planner','write','fix','spec','rule','gate','merge']);
const outcomes=new Set(['passed','failed','done','merged','ended','in_progress']);
const kinds=new Set(['scope_release','passed_to_merge','publish_to_review','review_to_gate','review_to_fix','handoff']);
const isTime=n=>Number.isSafeInteger(n)&&n>=0;
const validKeys=(v,allowed)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k));
const validCount=n=>Number.isSafeInteger(n)&&n>=0&&n<=1000000;
const validPr=n=>Number.isSafeInteger(n)&&n>0;
const prURL=n=>'https://github.com/frguthmann/Agentic_WebGPU/pull/'+n;
function validateFeed(d){
 const fail=()=>{throw Error('Invalid timeline feed')};
 if(!validKeys(d,['start','end','observedThrough','runs','edges','observations','pipelines','unknown','bench7Since'])||
  !isTime(d.start)||!isTime(d.end)||d.end<=d.start||d.end-d.start>WEEK||d.observedThrough!==null&&(!isTime(d.observedThrough)||d.observedThrough>d.end)||
  d.end>Date.now()+5*60000||!['runs','edges','observations','pipelines','unknown'].every(k=>Array.isArray(d[k])&&d[k].length<=50000))fail();
 const extended=d.bench7Since!==undefined;
 if(extended&&(!isTime(d.bench7Since)||d.bench7Since<d.start||d.observedThrough===null||d.bench7Since>d.observedThrough))fail();
 const pids=new Set(),rids=new Set(),edgeIDs=new Set();
 for(const p of d.pipelines){
  if(!validKeys(p,['alias','pr','prUrl','ticket','ticketUrl'])||!aliasRE('P').test(p.alias)||pids.has(p.alias)||
    p.pr!==undefined&&(!validPr(p.pr)||p.prUrl!==prURL(p.pr))||p.pr===undefined&&p.prUrl!==undefined||
    p.ticket!==undefined&&!/^T-\d{4}$/.test(p.ticket)||p.ticketUrl!==undefined&&(!p.ticket||!new RegExp('^https://github\\.com/frguthmann/Agentic_WebGPU/blob/main/tasks/[a-z0-9_-]+/'+p.ticket+'-[a-z0-9-]+\\.md$').test(p.ticketUrl)))fail();
  pids.add(p.alias)
 }
 for(const r of d.runs){
  const expected={planner:[3],write:extended?[1,2,7]:[1,2],fix:extended?[1,2,7]:[1,2],spec:[4],rule:[5],merge:[6]};
  if(!validKeys(r,['id','key','role','pipeline','takenAt','end','runningAt','result','bench','open','relatedPipelines','place','began','ended','observedStart','observedEnd','daily','gateKind'])||
    !aliasRE('E').test(r.key)||r.id!==r.key||rids.has(r.key)||!pids.has(r.pipeline)||!rolesAllowed.has(r.role)||
    (r.role==='gate'?r.bench!==undefined:!expected[r.role]?.includes(r.bench)||(r.bench===7&&r.takenAt<d.bench7Since))||
    r.daily!==undefined&&(r.daily!==true||r.role!=='gate'||r.relatedPipelines!==undefined||!d.pipelines.some(p=>p.alias===r.pipeline&&p.pr===undefined&&p.ticket===undefined))||
    r.gateKind!==undefined&&(r.role!=='gate'||!['targeted','full','shadow','plan'].includes(r.gateKind)||r.daily&&r.gateKind!=='full')||
    r.relatedPipelines!==undefined&&(!Array.isArray(r.relatedPipelines)||r.role!=='gate'||r.relatedPipelines.length===0||r.relatedPipelines.length>50||new Set(r.relatedPipelines).size!==r.relatedPipelines.length||r.relatedPipelines.some(a=>a===r.pipeline||!pids.has(a)))||
    !outcomes.has(r.result)||!isTime(r.takenAt)||!isTime(r.end)||r.takenAt>r.end||r.end<d.start||r.end>d.end||
    r.runningAt!==undefined&&(!isTime(r.runningAt)||r.runningAt<r.takenAt||r.runningAt>r.end)||
    r.place!==undefined&&(!AGENT_ROWS[r.place-1]||r.role==='gate'||r.role==='merge')||
    (r.began===undefined?r.ended!==undefined:!isTime(r.began)||!isTime(r.ended)||r.takenAt>r.began||r.began>=r.ended||r.ended>r.end||r.open===true)||
    (r.observedStart===undefined?r.observedEnd!==undefined:!isTime(r.observedStart)||!isTime(r.observedEnd)||r.takenAt>r.observedStart||r.runningAt===undefined||r.observedStart>r.runningAt||r.observedStart>=r.observedEnd||r.observedEnd>r.end||r.open===true||['gate','merge'].includes(r.role))||
    r.open!==undefined&&typeof r.open!=='boolean'||r.open===true&&(r.result!=='in_progress'||r.end!==d.observedThrough)||r.result==='in_progress'&&r.open!==true)fail();
  rids.add(r.key)
 }
 for(const e of d.edges){
  if(!validKeys(e,['from','to','kind'])||!rids.has(e.from)||!rids.has(e.to)||e.from===e.to||!kinds.has(e.kind))fail();
  const id=e.from+'|'+e.to+'|'+e.kind;if(edgeIDs.has(id))fail();edgeIDs.add(id)
 }
 for(const o of d.observations)if(!validKeys(o,['at','waiting','ready'])||!isTime(o.at)||o.at>d.end||
  o.waiting!==undefined&&!validCount(o.waiting)||o.ready!==undefined&&!validCount(o.ready))fail();
 for(const u of d.unknown)if(!validKeys(u,['bench','start','end'])||!Number.isInteger(u.bench)||u.bench<1||u.bench>(extended?8:7)||
  !isTime(u.start)||!isTime(u.end)||u.start<d.start||u.end>d.end||u.start>=u.end)fail();
 const prepared=prepareData(d,false);
 // Coverage must explicitly mark the complete unobserved suffix. Reject
 // data that could otherwise show nonexistent post-cutoff activity as empty.
 const cutoff=Math.max(d.start,d.observedThrough??d.start);
 for(const i of extended?[1,2,3,4,5,6,7,8]:[1,2,3,4,5,6,8]){const gap=prepared.unknownByBench[i].find(u=>u.start<=cutoff&&u.end>=d.end);if(cutoff<d.end&&!gap)fail()}
 if(extended&&d.bench7Since>d.start&&!prepared.unknownByBench[7].some(u=>u.start<=d.start&&u.end>=d.bench7Since))fail();
 return prepared
}
function joined(gaps){
 const merged=[];for(const u of gaps.sort((a,b)=>a.start-b.start)){const last=merged.at(-1);if(last&&u.start<=last.end)last.end=Math.max(last.end,u.end);else merged.push({...u})}return merged
}
/** The parts that two sorted lists of gaps have in common. */
function common(a,b){
 const out=[];let j=0;
 for(const u of a){while(j<b.length&&b[j].end<=u.start)j++;for(let n=j;n<b.length&&b[n].start<u.end;n++)out.push({start:Math.max(u.start,b[n].start),end:Math.min(u.end,b[n].end)})}
 return out
}
function prepareData(d,withInsights=true){
 const unknownByBench=Array.from({length:9},()=>[]);
 const unknown=(d.unknown||[]).map(u=>d.bench7Since===undefined&&u.bench===7?{...u,bench:8}:u);
 for(const u of (withInsights?withoutExplained(unknown,d.observedThrough):unknown))unknownByBench[u.bench].push({start:u.start,end:u.end});
 for(let i=1;i<=8;i++){
  unknownByBench[i]=joined(unknownByBench[i])
 }
 const pipelinesByAlias=new Map(d.pipelines.map(p=>[p.alias,p])),runsByBench=Array.from({length:9},()=>[]);
 const runs=[...d.runs].sort((a,b)=>a.takenAt-b.takenAt),rowOf=assignRows(runs),runsByRow=Array.from({length:17},()=>[]);
 for(const r of runs){runsByBench[r.role==='gate'?8:r.bench].push(r);runsByRow[rowOf.get(r.key)].push(r)}
 // A gap of the journal says nothing about an agent at work. A free agent stays known where the insights explain a free bench.
 const silent=joined(unknown.filter(u=>u.bench===3).map(({start,end})=>({start,end}))),nothingKnown=[1,2,3,4,5].map(i=>unknownByBench[i]).reduce(common);
 const unknownByRow=runsByRow.map((mine,i)=>{
  if(!isAgent(i))return subtractWitnesses(unknownByBench[i]||[],mine,d.observedThrough??d.start);
  return subtractWitnesses(joined([...nothingKnown.map(u=>({...u})),...common(silent,joined(mine.map(r=>({start:r.takenAt,end:r.end}))))]),mine,d.observedThrough??d.start)
 });
 // Bench totals must keep the same evidence as agent rows. Do this only after
 // computing the common unknown gaps: evidence for one bench says nothing
 // about other agents' occupancy. The raw silent periods remain diagnostic.
 for(let i=1;i<=8;i++)unknownByBench[i]=subtractWitnesses(unknownByBench[i],runsByBench[i],d.observedThrough??d.start,true);
 const tracks=new Map(runsByRow.flatMap(runs=>[...assignTracks(runs)]));
 return {...d,unknownByBench,unknownByRow,pipelinesByAlias,runsByBench,runsByRow,rowOf,silent,tracks,observations:[...d.observations].sort((a,b)=>a.at-b.at)}
}
function populatePipelines(){
 const sel=$('pipeline');let all=el('option',T('All pipelines','Tous les pipelines'));all.value='';sel.replaceChildren(all);
 const seen=new Set();for(let r of D.runs){for(let key of [r.pipeline,...(r.relatedPipelines||[])]){if(seen.has(key))continue;seen.add(key);const option=el('option',runName({pipeline:key})||key);option.value=key;sel.append(option)}}sel.value=pipeline||''
}
function fmtDate(ms){return formatter('date',{dateStyle:'short',timeStyle:'medium'}).format(ms)}
function showFreshness(){
 if(!D)return;
 const observed='observedThrough' in D?D.observedThrough:D.end;
 const age=n=>dur(Math.max(0,Date.now()-n));
 const source=refreshStatus==='offline'?T('Both feeds unavailable · retaining last valid data','Flux indisponibles · dernières données valides conservées'):
   refreshStatus==='snapshot'?T('Loading timeline','Chargement de la frise'):
   refreshStatus==='pending'?T('New data ready · waiting for interaction to finish','Nouvelles données prêtes · en attente de la fin de l’interaction'):
   activeFeedSource==='fast'?(!fastAvailable?T('Fast feed unavailable · retaining latest fast snapshot','Flux rapide indisponible · dernier snapshot rapide conservé'):T('Fast timeline · targets 10-minute generation, checked every minute','Frise rapide · génération visée toutes les 10 min, vérification chaque minute')):
   T('Hourly Pages fallback · checked every minute','Secours Pages horaire · vérifié chaque minute');
 const status=source+' · '+T('Generation: ','Génération : ')+fmtDate(D.end)+T(' ('+age(D.end)+' ago)',' (il y a '+age(D.end)+')');
 const obs=observed===null?T('No verified journal observation','Aucune observation vérifiée du journal'):
   T('Last verified journal observation: ','Dernière observation vérifiée du journal : ')+fmtDate(observed)+' · '+age(observed)+T(' ago',' auparavant')+(Date.now()-observed>10*60000?T(' · coverage may be stale',' · couverture potentiellement ancienne'):'');
 $('feedStatus').textContent=status;$('observationStatus').textContent=obs;
 const details=Date.parse(INSIGHTS.generatedAt);$('insightStatus').textContent=Number.isFinite(details)?T('Detailed causes and approval waits: matched snapshot generated ','Causes détaillées et attentes d’accord : snapshot correspondant généré ')+fmtDate(details):T('Detailed causes are unavailable.','Causes détaillées indisponibles.');
 $('feedStatus').classList.toggle('stale',refreshStatus==='offline'||Date.now()-D.end>(activeFeedSource==='fast'?25:75)*60000)
}
function pipelineIdentity(d,alias){return d.pipelines.find(p=>p.alias===alias)}
function mapPipeline(old,alias,next){
 if(!alias)return null;if(next.pipelines.some(p=>p.alias===alias))return alias;
 const p=pipelineIdentity(old,alias);if(!p)return null;
 return next.pipelines.find(q=>p.pr!==undefined?q.pr===p.pr:p.ticket&&q.ticket===p.ticket)?.alias||null
}
function mapRun(old,key,next){
 if(!key)return null;const exact=next.runs.find(r=>r.key===key);if(exact)return exact;
 const r=old.runs.find(x=>x.key===key);if(!r)return null;
 const aliases=[r.pipeline,...(r.relatedPipelines||[])].map(a=>mapPipeline(old,a,next)).filter(Boolean);return next.runs.find(x=>aliases.some(a=>hasPipeline(x,a))&&x.role===r.role&&slot(x)===slot(r)&&Math.abs(x.takenAt-r.takenAt)<=1000)||null
}
function canApplyPending(){
 return !(pinchGesture||drag||touchTrack||$('ticketDialog').open||Date.now()-lastScrollAt<300||document.visibilityState==='hidden')
}
function schedulePending(){
 if(!pendingData||refreshTimer!==null)return;
 refreshTimer=setTimeout(()=>{refreshTimer=null;applyPending()},350)
}
function applyPending(){
 if(!pendingData||!D)return false;
 if(!canApplyPending()){if(!$('ticketDialog').open&&document.visibilityState!=='hidden')schedulePending();return false}
 const raw=pendingData,source=pendingFeedSource,insights=pendingInsights;pendingData=null;pendingFeedSource=null;pendingInsights=null;
 if(raw.end<D.end||compareTimeline(raw,D)<0)return false;
 if(raw.end===D.end&&(!insights||INSIGHTS.generatedAt))return false;
 setInsights(insights);const next=prepareData(raw);
 const old=D,oldStart=start,oldEnd=end,oldCursor=cursor,oldZoom=timeZoom,oldInspection=inspection;
 const oldPipeline=pipeline,oldRun=selected?mapRun(old,selected.key,next):null,oldState=selected?.state;
 const edgeFrom=selectedEdge?mapRun(old,selectedEdge.from,next):null,edgeTo=selectedEdge?mapRun(old,selectedEdge.to,next):null,edgeKind=selectedEdge?.kind;
 const scroll=sc.scrollLeft;
 const follow=followLatest&&Math.abs(oldEnd-old.end)<1000&&oldZoom===1&&!oldInspection&&!oldPipeline&&!selectedEdge;
 D=next;activeFeedSource=source||activeFeedSource;pipeline=mapPipeline(old,oldPipeline,next);selected=null;selectedEdge=null;inspection=null;
 if(follow){start=Math.max(next.start,next.end-followLatest);end=next.end;cursor=end;timeZoom=1}
 else{const span=Math.min(oldEnd-oldStart,next.end-next.start);start=clamp(oldStart,next.start,next.end-span);end=clamp(oldEnd,start+Math.min(60000,span),next.end);if(end-start<Math.min(span,60000))end=Math.min(next.end,start+span);if(oldEnd<=next.start)end=Math.min(next.end,start+span);cursor=clamp(oldCursor??end,start,end);timeZoom=oldZoom}
 populatePipelines();showProvenance();refreshStatus='live';
 const edge=edgeFrom&&edgeTo?D.edges.find(e=>e.from===edgeFrom.key&&e.to===edgeTo.key&&e.kind===edgeKind):null;
 if(edge)selectDependency(edge,edgeFrom,edgeTo,false);
 else if(oldRun&&oldState){
  const phases=partsFor(oldRun).filter(([a,b,k])=>k===oldState&&b>start&&a<end);
  const phase=phases.find(([a,b])=>oldInspection?.at>=a&&oldInspection.at<b)||phases[0];
  if(phase)selectRun(oldRun,oldState,phase[0],phase[1]);else if(pipeline)selectPipeline(pipeline);else defaultDetail()
 }else if(pipeline)selectPipeline(pipeline);
 else if(oldInspection?.bench&&shownRows().includes(oldInspection.bench)&&oldInspection.at>=start&&oldInspection.at<=end){
  const i=oldInspection.bench,t=oldInspection.at;
  if(unknownFor(i).some(u=>u.start<=t&&t<u.end))selectUnknown(i,t);
  else {const active=series(i).map(r=>[r,partsFor(r).find(([a,b])=>a<=t&&t<b)]).find(([,part])=>part);if(active)selectRun(active[0],active[1][2],active[1][0],active[1][1]);else selectEmpty(i,t)}
 }else{inspection=null;defaultDetail()}
 showObservation(cursor??end);render();sc.scrollLeft=follow?0:clamp(scroll,0,scrollMax());updateScrollControl();showFreshness();return true
}
async function refreshLive(){
 if(refreshBusy||document.visibilityState==='hidden')return;
 refreshBusy=true;let timeout,controller;
 try{
  if(typeof AbortController==='function'){controller=new AbortController();timeout=setTimeout(()=>controller.abort(),15000)}
  const feed=await loadTimelineProjection(validateFeed,controller?.signal);
  fastAvailable=feed.fastAvailable;const next=feed.data;
  if(!D||(next.end>D.end||next.end===D.end&&feed.insights&&!INSIGHTS.generatedAt)&&compareTimeline(next,D)>=0&&(pendingData===null||next.end>pendingData.end&&compareTimeline(next,pendingData)>=0||next.end===pendingData.end&&feed.insights&&!pendingInsights)){pendingData=next;pendingFeedSource=feed.source;pendingInsights=feed.insights;refreshStatus='pending';applyPending()}
  else if(!pendingData&&D&&'observedThrough' in D)refreshStatus='live';
 }catch(e){if(!pendingData)refreshStatus='offline'}
 finally{if(timeout)clearTimeout(timeout);refreshBusy=false;showFreshness()}
}
function startLivePolling(){
 if(typeof document.visibilityState==='undefined'||typeof setInterval!=='function')return;
 const tick=()=>{if(document.visibilityState!=='hidden'){applyPending();refreshLive();showFreshness()}};
 document.addEventListener('visibilitychange',tick);tick();setInterval(tick,60000)
}
function moveRangeControls(){
 const controls=$('rangePresets'),anchor=window.matchMedia('(max-width:750px)').matches?$('traceShell'):$('periodRange');
 if(controls.nextElementSibling!==anchor)anchor.before(controls)
}
function ready(data){
 D=prepareData(data);start=Math.max(D.start,D.end-3600000);end=D.end;cursor=end;showObservation(cursor);
 populatePipelines();const sel=$('pipeline');sel.onchange=()=>selectPipeline(sel.value);$('clear').onclick=()=>selectPipeline('');
 $('h1').onclick=()=>range(D.end-HOUR,D.end,true);$('h6').onclick=()=>range(D.end-6*HOUR,D.end,true);$('h24').onclick=()=>range(D.end-DAY,D.end,true);$('more').onclick=showAllTickets;$('all').onclick=()=>range(D.end-WEEK,D.end,true);$('back').onclick=()=>shiftPeriod(-.25);$('forward').onclick=()=>shiftPeriod(.25);
 $('fit').onclick=fit;$('zin').onclick=()=>zoomTo(1.6);$('zout').onclick=()=>zoomTo(1/1.6);$('panBack').onclick=()=>pan(-.6);$('panForward').onclick=()=>pan(.6);
 $('dep').onchange=$('gate').onchange=render;$('start').oninput=e=>range(Math.min(D.start+Number(e.target.value)*1000,end-60000),end);$('end').oninput=e=>range(start,Math.max(start+60000,Math.min(D.end,D.start+Number(e.target.value)*1000)));
 svg.addEventListener('wheel',ev=>{if(Math.abs(ev.deltaX)>Math.abs(ev.deltaY)||ev.shiftKey)return;ev.preventDefault();zoomTo(Math.exp(Math.sign(ev.deltaY)*-.18),ev.clientX-sc.getBoundingClientRect().left)},{passive:false});
 svg.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil&&(pipeline||selectedEdge))selectPipeline('')});
 svg.addEventListener('pointerdown',ev=>{if(ev.pointerType!=='mouse'||ev.button!==0)return;drag={x:ev.clientX,scroll:sc.scrollLeft,moved:false}});
 window.addEventListener('pointermove',ev=>{if(!drag)return;let dx=ev.clientX-drag.x;if(Math.abs(dx)>5)drag.moved=true;if(drag.moved){sc.scrollLeft=clamp(drag.scroll-dx,0,scrollMax());updateScrollControl()}});
 for(const kind of ['pointerdown','scroll'])window.addEventListener(kind,hideTip,{capture:true,passive:true});
 window.addEventListener('pointerup',()=>{setTimeout(()=>{drag=null;applyPending()},50)});window.addEventListener('pointercancel',()=>{if(touchTrack)touchTrack.moved=true;drag=null;hideTip();schedulePending()});
 showProvenance();defaultDetail();
 $('pinLabels').onclick=togglePin;sc.addEventListener('click',ev=>{if(Date.now()<suppressClickUntil){ev.stopPropagation();return}if(!pinned||ev.detail===0)return;const x=ev.clientX-sc.getBoundingClientRect().left;if(x>=0&&x<layout.L){ev.stopPropagation()}},true);
 sc.addEventListener('touchstart',beginPinch,{capture:true,passive:false});sc.addEventListener('touchmove',movePinch,{capture:true,passive:false});window.addEventListener('touchend',finishPinch,{capture:true,passive:true});window.addEventListener('touchcancel',finishPinch,{capture:true,passive:true});sc.addEventListener('scroll',()=>{lastScrollAt=Date.now();if(touchTrack){touchTrack.moved=true;suppressClickUntil=Date.now()+350}updateScrollControl();schedulePending()},{passive:true});$('scrollPosition').oninput=e=>{sc.scrollLeft=Number(e.target.value);updateScrollControl()};
 const closeDialog=()=>{const dialog=$('ticketDialog');if(dialog.close)dialog.close();else dialog.removeAttribute('open');applyPending()};
 $('closeDialog').onclick=closeDialog;
 // A tap beside the window lands on its backdrop, which belongs to the dialog too: only the position tells them apart.
 $('ticketDialog').addEventListener('click',ev=>{
  if(ev.target!==$('ticketDialog'))return;
  const box=$('ticketDialog').getBoundingClientRect();
  if(ev.clientX<box.left||ev.clientX>box.right||ev.clientY<box.top||ev.clientY>box.bottom)closeDialog()
 });
 $('ticketDialog').addEventListener('close',applyPending);
 moveRangeControls();const resize=()=>{moveRangeControls();if(layout&&Math.abs(sc.clientWidth-layout.viewport)>1){render()}else updateScrollControl()};window.addEventListener('resize',resize,{passive:true});if(typeof ResizeObserver==='function'){const observer=new ResizeObserver(resize);observer.observe(sc)}
 $('en').onclick=()=>switchLanguage('en');$('fr').onclick=()=>switchLanguage('fr');render();showFreshness()
}
function showProvenance(){ $('provenance').textContent=T('A minimal public projection of actual historical workflow events. ','Une projection publique minimale des événements historiques réels. ')+D.runs.length+' '+T('events','événements')+' · '+D.edges.length+' '+T('observed relationships','liens observés')+' · '+T('Available period: ','Plage disponible : ')+fmtDate(D.start)+'–'+fmtDate(D.end)+T(' (Paris time).',' (heure de Paris).') }
function switchLanguage(next){
 if(next===lang)return;lang=next;document.documentElement.lang=lang;translatedLabels();
 for(let n of document.querySelectorAll('[data-fr]')){n.dataset.en??=n.textContent;n.textContent=lang==='fr'?n.dataset.fr:n.dataset.en}
 for(let n of document.querySelectorAll('[data-fr-aria]')){n.dataset.enAria??=n.getAttribute('aria-label');n.setAttribute('aria-label',lang==='fr'?n.dataset.frAria:n.dataset.enAria)}
 $('en').classList.toggle('selected',lang==='en');$('fr').classList.toggle('selected',lang==='fr');$('pipeline').firstChild.textContent=T('All pipelines','Tous les pipelines');
 const button=$('pinLabels');button.textContent=pinned?T('Agents pinned','Agents épinglés'):T('Pin agents','Épingler les agents');button.setAttribute('aria-label',pinned?T('Unpin agents','Désépingler les agents'):T('Pin agents','Épingler les agents'));
 showProvenance();if(pipeline)selectPipeline(pipeline);else defaultDetail();render();showFreshness()
}
// The fast projection and the historical hourly Pages file are independent.
async function bootTimeline(){
 let timer,controller;
 try{
  if(typeof AbortController==='function'){controller=new AbortController();timer=setTimeout(()=>controller.abort(),15000)}
  const feed=await loadTimelineProjection(validateFeed,controller?.signal);
  activeFeedSource=feed.source;fastAvailable=feed.fastAvailable;refreshStatus='live';setInsights(feed.insights);ready(feed.data);startLivePolling()
 }catch(e){document.body.textContent=T('Unable to load timeline: ','Impossible de charger la trace : ')+e.message}
 finally{if(timer)clearTimeout(timer)}
}
bootTimeline();
