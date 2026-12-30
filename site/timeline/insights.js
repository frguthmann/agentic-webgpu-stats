'use strict';
// What held the loop back: a layer on top of app.js, from insights.json. app.js draws the timeline and
// calls the functions below. Without that file the timeline still works, and the page says what is missing.
const NO_INSIGHTS={causesKnown:false,runs:{},edges:[],waits:[],empty:[],pipelines:[]};
let INSIGHTS=NO_INSIGHTS,allTickets=false;
const CAUSE_COLORS={francois:'#4f7fe0',files:'#a8683a',limit:'#5f7387',turn:'#5f7387'};
const WAIT_COLORS={approval:'#8fb2ff',check:'#6fd3e0',stuck:'#6d7f96'};
const causeName=k=>({francois:T('Waiting for François','Attente de François'),files:T('Files held by another PR','Fichiers pris par une autre PR'),limit:T('Too many open PRs','Trop de PR ouvertes'),turn:T('Waiting for the next loop turn','Attente du prochain tour de la boucle'),stock:T('Enough tickets are ready','Assez de tickets prêts'),nothing:T('Nothing to do','Rien à faire'),stopped:T('Loop stopped (known stop)','Boucle arrêtée (arrêt connu)'),silent:T('Loop silent, cause unknown','Boucle muette, cause inconnue')}[k]||T('Cause unknown','Cause inconnue'));
const waitName=k=>({approval:T('Approval needed (protected file)','Accord attendu (fichier protégé)'),check:T('Visual check needed','Contrôle visuel attendu'),stuck:T('Stuck after 3 rounds','Bloquée après 3 essais')}[k]);
const waitAsRun=w=>({...w,takenAt:w.from,role:'francois',end:w.to,result:'done'});
const insightOf=r=>INSIGHTS.runs[r.key]||{};
const share=(v,all)=>all?Math.round(100*v/all)+' %':'—';

/** Install only details paired with the currently displayed timeline. */
function setInsights(next){
 INSIGHTS=next?(next.version===1?{...next,empty:next.empty.map(e=>e.bench===7?{...e,bench:8}:e)}:next):NO_INSIGHTS;
}
/** The feed calls a gap of 10 minutes unknown. A bench that was free before and after such a gap did not work: its cause is known. */
function withoutExplained(unknown,observedThrough){
 // Hourly explanations are not evidence beyond the newer projection's observed cutoff.
 const cutoff=Math.min(INSIGHTS.to??0,observedThrough??0);
 const known=INSIGHTS.empty.filter(e=>!['unknown','silent','stopped'].includes(e.cause)&&e.from<cutoff).map(e=>({...e,to:Math.min(e.to,cutoff)})).sort((a,b)=>a.from-b.from);
 return unknown.flatMap(u=>{
  const out=[];let from=u.start;
  for(const e of known){if(e.bench!==u.bench||e.to<=from||e.from>=u.end)continue;if(e.from>from)out.push({...u,start:from,end:e.from});from=Math.max(from,e.to)}
  if(from<u.end)out.push({...u,start:from});return out})
}
function allEdges(){return [...D.edges,...INSIGHTS.edges.map(e=>({from:e.from??e.wait,to:e.to,kind:e.kind}))]}
function whyLabel(r){
 const w=insightOf(r).why;if(!w)return '';
 if(w.rules)return w.rules.length?w.rules.join(', '):T('Rule not identified','Règle non identifiée');
 if('unmet' in w)return w.unmet?w.unmet+' '+T(w.unmet>1?'criteria not met':'criterion not met',w.unmet>1?'critères non remplis':'critère non rempli'):T('Criterion not identified','Critère non identifié');
 return {tests:T('A test failed','Un test échoue'),types:T('Type error','Erreur de type'),budgets:T('Performance budget','Budget de performance')}[w.step]||T('Step not identified','Étape non identifiée')
}
/** Total time of some waits inside the chosen period. Two at once count once. */
function hisTime(){
 let total=0,until=start;
 for(const w of INSIGHTS.waits.filter(w=>w.kind!=='stuck').sort((a,b)=>a.from-b.from)){const a=Math.max(w.from,until),b=Math.min(w.to,end);if(b>a){total+=b-a;until=b}}
 return total
}

function drawHisLabel(host,y,L,row){
 host.append(node('rect',{x:0,y:y-5,width:L,height:row,fill:'#151f29'}),node('text',{x:8,y:y+14,class:'tracklabel'},'François'),node('text',{x:8,y:y+31,class:'trackmetric'},T('asked','sollicité')))
}
function drawInsights(Y,barH,lanes,W,row){
 const calm=()=>!drag?.moved&&Date.now()>=suppressClickUntil;
 append('rect',{x:0,y:Y(0)-5,width:W,height:row,fill:'#151f29','fill-opacity':.6});drawHisLabel(svg,Y(0),layout.L,row);
 const rows=[],height=(barH-3)/4;
 for(const w of INSIGHTS.waits){
  let k=rows.findIndex(until=>until<=w.from);if(k<0)k=rows.length;rows[k]=w.to;
  const a=Math.max(w.from,start),b=Math.min(w.to,end);if(b<=a)continue;
  const say='#'+w.pr+' · '+waitName(w.kind)+'\n'+fmt(w.from)+' — '+fmt(w.to)+' · '+dur(w.to-w.from);
  const bar=append('rect',{x:timeX(a),y:Y(0)+1+(k%4)*(height+1),width:Math.max(2,timeX(b)-timeX(a)),height,rx:2,fill:WAIT_COLORS[w.kind],class:'bar'+(pipeline&&w.pipeline!==pipeline?' dimmed':''),tabindex:'0',role:'button','aria-label':say.replace('\n',' · '),'data-wait':w.key});
  bar.append(node('title',{},say));
  bar.addEventListener('click',ev=>{if(calm()){ev.stopPropagation();selectWait(w)}});bar.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();selectWait(w)}});
  bar.addEventListener('pointerenter',ev=>{if(ev.pointerType!=='touch')showTip(ev,say)});bar.addEventListener('pointerleave',hideTip)
 }
}
/** The first tap selects its pipeline, the second opens the details, as for the blocks. */
function selectWait(w){
 if(selected?.key===w.key){openDialog(T('Wait details','Détail de l’attente'));return}
 inspection={kind:'wait'};selected={key:w.key};selectedEdge=null;pipeline=w.pipeline;cursor=clamp(w.from,start,end);
 const dl=el('dl');addDL(dl,'PR',link('#'+w.pr,prURL(w.pr)));addDL(dl,T('Start','Début'),fmt(w.from));addDL(dl,T('End','Fin'),w.open?T('still waiting','toujours en attente'):fmt(w.to));addDL(dl,T('Duration','Durée'),dur(w.to-w.from));
 const held=Math.max(0,...INSIGHTS.empty.filter(e=>e.cause==='francois'&&e.by.includes('#'+w.pr)&&e.from<w.to&&e.to>w.from).map(e=>e.tickets));
 if(held)addDL(dl,T('Ready tickets held','Tickets prêts retenus'),String(held));
 $('detailBody').replaceChildren(el('p',waitName(w.kind)),dl);render()
}
/** The journal has causes for its benches, not for an agent: a place to write or fix that stayed empty says why agents were free. */
function freeCause(i,t){const benches=isAgent(i)?[1,2,7]:[i];return INSIGHTS.empty.find(e=>benches.includes(e.bench)&&e.from<=t&&t<e.to)}
function emptyDetail(i,t){
 const e=freeCause(i,t);
 if(!e)return el('p',isAgent(i)?T('This agent had no task, and no place to write or fix was empty.','Cet agent n’avait pas de tâche, et aucune place pour écrire ou corriger n’était vide.'):T('Nothing was running at this recorded instant.','Rien ne tournait à cet instant enregistré.'));
 const dl=el('dl');addDL(dl,isAgent(i)?T('Why no ticket started','Pourquoi aucun ticket ne partait'):'Cause',causeName(e.cause));if(e.by)addDL(dl,T('Held by','Retenu par'),e.by.join(', '));if(e.tickets)addDL(dl,T('Ready tickets held','Tickets prêts retenus'),String(e.tickets));
 addDL(dl,T('Start','Début'),fmt(e.from));addDL(dl,T('End','Fin'),fmt(e.to));addDL(dl,T('Duration','Durée'),dur(e.to-e.from));return dl
}

/** The headline, the causes and the tickets of the chosen period. */
function showInsights(){
 $('noCauses').hidden=INSIGHTS.causesKnown;$('hisTotal').textContent=INSIGHTS.causesKnown?dur(hisTime()):'—';
 $('mergedTotal').textContent=INSIGHTS.pipelines.filter(p=>p.state==='merged'&&p.end>start&&p.end<=end).length;
 const writerIds=D.bench7Since===undefined?[1,2]:[1,2,7],writers=writerIds.map(i=>benchMetrics(i)),known=writerIds.length*(end-start)-writers.reduce((n,m)=>n+m.u,0),empty=writers.reduce((n,m)=>n+m.e,0);
 const total={},blame={};
 for(const e of INSIGHTS.empty){const t=writerIds.includes(e.bench)?clip(e.from,e.to):0;if(!t||['silent','stopped'].includes(e.cause))continue;total[e.cause]=(total[e.cause]||0)+t;for(const by of e.by||[])blame[by]=(blame[by]||0)+t}
 const list=Object.entries(total).sort((a,b)=>b[1]-a[1]),all=list.reduce((n,[,t])=>n+t,0),box=$('causes');
 const quote=causeName(list[0]?.[0]).replace(/^./,c=>c.toLowerCase());
 const agents=agentTotals(),busy=T('The agents were busy ','Les agents ont été occupés ')+(agents.x>=1000?T('at most ','au plus '):'')+share(agents.a,agents.known)+T(' of the time. ',' du temps. ');
 $('headline').textContent=known<60000?T('The journal says nothing about the agents in this period.','Le journal ne dit rien des agents sur cette période.'):
  empty<1000?busy+T('The places to write or fix were busy the whole time.','Les places pour écrire ou corriger ont été occupées tout le temps.'):
  busy+T('The places to write or fix were empty ','Les places pour écrire ou corriger ont été vides ')+share(empty,known)+T(' of the time.',' du temps.')+(INSIGHTS.causesKnown&&all?T(' Main cause: ',' Cause principale : ')+quote+' ('+share(list[0][1],all)+T(' of the empty time).',' du temps vide).'):'');
 box.replaceChildren();
 for(const [k,t] of list){const line=el('div'),name=el('span'),dot=el('i'),bar=el('div'),fill=el('i');line.className='cause';dot.className='swatch';bar.className='meter';dot.style.background=fill.style.background=CAUSE_COLORS[k]||COL.e;fill.style.width=100*t/all+'%';bar.append(fill);name.append(dot,causeName(k));line.append(name,bar,el('b',dur(t)));box.append(line)}
 if(!list.length)box.append(el('p',T('No empty period with a known cause here.','Aucune période vide de cause connue ici.')));
 const top=Object.entries(blame).sort((a,b)=>b[1]-a[1]).slice(0,4);
 $('blame').textContent=top.length?T('PRs and tickets that held the others: ','PR et tickets qui retenaient les autres : ')+top.map(([n,t])=>n+' ('+dur(t)+')').join(', ')+'. '+T('Time of implementer benches added up.','Temps des postes d’implémentation additionné.'):'';
 showTickets()
}
function showAllTickets(){allTickets=true;showTickets()}
function showTickets(){
 const body=$('tickets'),list=INSIGHTS.pipelines.filter(p=>p.end>start&&p.start<end);body.replaceChildren();
 for(const item of allTickets?list:list.slice(0,10)){
  // Launch includes reservations that were never confirmed, so do not add it to work.
  const p=item;
  const tr=el('tr'),name=el('td'),split=el('td'),bar=el('div');tr.tabIndex=0;if(pipeline===p.pipeline)tr.className='on';
  name.append(el('b',[p.ticket,p.pr?'#'+p.pr:null].filter(Boolean).join(' · ')));if(p.title)name.append(el('small',p.title.replace(/^T-\d{4}: /,'')));
  bar.className='meter';for(const [k,color] of [['work',TASK_COLORS.machine],['launch',COL.w],['francois',CAUSE_COLORS.francois],['silent',UNKNOWN_FILL],['other',COL.e]]){const part=el('i');part.style.width=100*p[k]/Math.max(1,p.total)+'%';part.style.background=color;bar.append(part)}
  split.append(bar);
  const state=p.state==='no PR'&&p.sentBack?T('Sent back','Renvoyé'):{merged:T('Merged','Fusionné'),open:T('Open','Ouvert'),closed:T('Closed','Fermé'),'no PR':T('No PR yet','Pas de PR')}[p.state];
  const work=el('td',(p.workUpperBound===undefined?'≈ ':p.workUpperBound>0?'≤ ':'')+dur(p.work));
  if(p.workUpperBound===undefined)work.title=T('Legacy estimate; exact work may be unknown','Estimation historique ; travail exact parfois inconnu');
  else if(p.workUpperBound>0)work.title=T('Of this time, an upper bound: ','Dont une borne haute : ')+dur(p.workUpperBound);
  tr.append(name,el('td',state),el('td',dur(p.total)),split,work,el('td',p.francois?dur(p.francois):'–'),el('td',String(p.fixes)),el('td',String(p.failedReviews+p.failedGates)));
  const go=()=>{selectPipeline(p.pipeline);$('traceShell').scrollIntoView({block:'center',behavior:'smooth'})};
  tr.addEventListener('click',go);tr.addEventListener('keydown',ev=>{if(ev.key==='Enter')go()});body.append(tr)
 }
 $('more').hidden=allTickets||list.length<=10;$('more').textContent=T('Show all ','Tout afficher : ')+list.length
}
