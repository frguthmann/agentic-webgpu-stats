'use strict';
const $=id=>document.getElementById(id);
const NS='http://www.w3.org/2000/svg',COL={a:'#52d6a5',w:'#f2b848',e:'#435363',u:'#2a3440'};
// Why a bench is empty. The first three are worth acting on, the others are normal.
const CAUSE={francois:'#8f63d2',files:'#a8683a',silent:'#803a46',stopped:'#2f3c49',turn:'#5b6b7b',limit:'#5b6b7b',nothing:'#435363',stock:'#435363',unknown:'#435363'};
const WAIT={approval:'#c3a2ff',check:'#9fb4ff',stuck:'#7b6a94'};
const REPO='https://github.com/frguthmann/Agentic_WebGPU/pull/';
let lang='en';
const T=(en,fr)=>lang==='fr'?fr:en, dec=n=>String(n).replace('.',lang==='fr'?',':'.');
let roles,abbrev,labels,causes,waitKinds;
function translatedLabels(){
 roles=lang==='fr'?['Implémenteur 1','Implémenteur 2','Planificateur','Revue de spécification','Revue des règles','Sauvegarde Git','Gate distant']:['Implementer 1','Implementer 2','Planner','Spec review','Rule review','Git merge','Remote gate'];
 abbrev=lang==='fr'?['Impl. 1','Impl. 2','Planif.','Rev. spéc.','Rev. règles','Git','Gate ext.']:['Impl. 1','Impl. 2','Planner','Spec','Rules','Git','Gate'];
 causes=lang==='fr'?{francois:'Attente de François',files:'Fichiers pris par une autre PR',silent:'Boucle muette, cause inconnue',stopped:'Boucle arrêtée (arrêt connu)',turn:'Attend le prochain tour de la boucle',limit:'Trop de PR ouvertes',nothing:'Rien à faire',stock:'Assez de tickets prêts',unknown:'Cause inconnue'}:{francois:'Waiting for François',files:'Files held by another PR',silent:'Loop silent, cause unknown',stopped:'Loop stopped (known stop)',turn:'Waiting for the next loop turn',limit:'Too many open PRs',nothing:'Nothing to do',stock:'Enough tickets are ready',unknown:'Cause unknown'};
 waitKinds=lang==='fr'?{approval:'Accord attendu (fichier protégé)',check:'Contrôle visuel attendu',stuck:'Bloquée après 3 essais'}:{approval:'Approval needed (protected file)',check:'Visual check needed',stuck:'Stuck after 3 rounds'};
 labels=lang==='fr'?{fix:'Correction',write:'Implémentation',planner:'Planification',spec:'Revue spéc.',rule:'Revue règles',merge:'Merge',gate:'Gate complet'}:{fix:'Fix',write:'Implementation',planner:'Planning',spec:'Spec review',rule:'Rule review',merge:'Merge',gate:'Full gate'};
}
translatedLabels();
const edgeLabel=e=>({
 approval_to_run:T('Answer from François to next step','Réponse de François vers la suite'),
 gate_to_fix:T('Failed gate to fix','Gate rouge vers correction'),
 passed_to_merge:T('Passed gate to merge','Gate vert vers merge'),
 publish_to_review:T('Publication to review','Publication vers revue'),
 review_to_gate:T('Passed review to gate','Revue verte vers gate'),
 review_to_fix:T('Failed review to fix','Revue rouge vers correction'),
 handoff:T('Recorded handoff','Passage de relais observé')
}[e.kind]||T('Recorded handoff','Passage de relais observé'));
const resultLabel=r=>({in_progress:T('Active at cutoff','Actif à la coupure'),merged:T('Merged','Mergé'),failed:T('Failed','Échec'),passed:T('Passed','Réussi'),done:T('Done','Terminé'),ended:T('Ended','Terminé'),blocked:T('Sent back','Renvoyé'),lost:T('Agent lost','Agent perdu')}[r.result]||T('Unknown','Inconnu'));
const svg=$('timeline'),overlay=$('laneOverlay'),tip=$('tooltip'),sc=$('traceScroll');
const whyLabel=r=>{const w=r.why;if(!w)return'';
 if(w.rules)return w.rules.length?w.rules.join(', '):T('Rule not identified','Règle non identifiée');
 if('unmet' in w)return w.unmet?w.unmet+' '+T('criteria not met','critère(s) non rempli(s)'):T('Criterion not identified','Critère non identifié');
 return {tests:T('A test failed','Un test échoue'),types:T('Type error','Erreur de type'),budgets:T('Performance budget','Budget de performance')}[w.step]||T('Step not identified','Étape non identifiée')};
const dayFormat=()=>new Intl.DateTimeFormat(lang==='fr'?'fr-FR':'en-GB',{timeZone:'Europe/Paris',day:'numeric',month:'short'});
const fmt=ms=>{const day=dayFormat(),d=day.format(ms);return (D&&d!==day.format(D.end)?d+' ':'')+clock(ms)};
const clock=ms=>new Intl.DateTimeFormat(lang==='fr'?'fr-FR':'en-GB',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(ms);
const short=ms=>clock(ms).slice(0,5);
const dur=ms=>{let sec=Math.max(0,Math.round(ms/1000)),m=Math.floor(sec/60),s=sec%60,h=Math.floor(m/60);return h?h+' h '+String(m%60).padStart(2,'0')+' min':m?m+' min '+String(s).padStart(2,'0')+' s':s+' s'};
let D,start,end,cursor=null,selected=null,selectedEdge=null,pipeline=null,pinned=true,timeZoom=1,layout=null,drag=null,press=null,pinchGesture=null,suppressClickUntil=0;
const clip=(a,b)=>Math.max(0,Math.min(end,b)-Math.max(start,a));
const slot=r=>r.from!==undefined&&r.kind?0:r.bench;
const laneName=i=>i?roles[i-1]:'François';
const pipelineInfo=r=>D.byName.get(r.pipeline);
const runName=r=>{let p=pipelineInfo(r),pr=r.pr||p?.pr;const name=[p?.ticket,pr?'#'+pr:null].filter(Boolean).join(' · ')||(r.role==='planner'?labels.planner:r.pipeline);return r.members?name+' +'+(r.members.length-1):name};
const pipelineKey=r=>r.pipeline;
const pipelineMatches=r=>!pipeline||r.pipeline===pipeline;
const node=(tag,attrs={},txt)=>{let n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(txt!==undefined)n.textContent=txt;return n};
const append=(tag,attrs,txt)=>{let n=node(tag,attrs,txt);svg.append(n);return n};
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const scrollMax=()=>Math.max(0,sc.scrollWidth-sc.clientWidth);
function computeLayout(){let viewport=Math.max(260,sc.clientWidth||810),small=viewport<650,L=small?92:136,R=small?14:24,base=Math.max(120,viewport-L-R),P=base*timeZoom,top=46,row=small?45:57,lanes=$('gate').checked?7:6,H=top+row*(lanes+1)+34;return {viewport,L,R,P,W:L+P+R,H,top,row,lanes}}
function timeX(t){return layout.L+(t-start)/(end-start)*layout.P}
function timeAtX(x){return clamp(start+(x-layout.L)/layout.P*(end-start),start,end)}
function range(a,b){const span=Math.min(D.end-D.start,Math.max(60000,b-a));a=clamp(a,D.start,D.end-span);start=a;end=a+span;timeZoom=1;sc.scrollLeft=0;render()}
function shiftPeriod(frac){const span=end-start;range(start+span*frac,end+span*frac)}
function pan(frac){sc.scrollLeft=clamp(sc.scrollLeft+layout.viewport*frac,0,scrollMax());updateScrollControl()}
function fit(){timeZoom=1;sc.scrollLeft=0;render();updateScrollControl()}
function zoomTo(factor,localX){if(!layout)return;let x=localX??(layout.L+Math.max(1,layout.viewport-layout.L)/2);x=clamp(x,pinned?layout.L:0,layout.viewport);let at=timeAtX(sc.scrollLeft+x);let next=clamp(timeZoom*factor,1,128);if(Math.abs(next-timeZoom)<1e-8)return;timeZoom=next;render();sc.scrollLeft=clamp(timeX(at)-x,0,scrollMax());updateScrollControl()}
function sync(){let h=D.end-D.start;$('start').max=$('end').max=Math.ceil(h/1000);$('start').value=Math.round((start-D.start)/1000);$('end').value=Math.round((end-D.start)/1000);$('from').textContent=fmt(start);$('to').textContent=fmt(end);for(let [id,hours] of Object.entries(PERIODS)){$(id).classList.toggle('selected',Math.abs(end-D.end)<1000&&Math.abs(start-Math.max(D.start,D.end-hours*3600000))<1000)}$('fit').classList.toggle('selected',timeZoom===1);$('zout').disabled=timeZoom<=1;$('zin').disabled=timeZoom>=128;$('pipeline').value=pipeline||'';$('clear').disabled=!pipeline&&!selectedEdge}
const PERIODS={h1:1,h6:6,h24:24,all:48};
function series(i){return D.runs.filter(r=>slot(r)===i).sort((a,b)=>a.takenAt-b.takenAt)}
// While the loop is silent nobody knows whether its agents work: that time is neither active nor waiting.
const silent=(a,b)=>{const x=Math.max(a,start),y=Math.min(b,end);return y<=x?0:D.silences.reduce((t,q)=>t+Math.max(0,Math.min(y,q.to)-Math.max(x,q.from)),0)};
const lit=(a,b)=>clip(a,b)-silent(a,b);
function metrics(i){let a=0,w=0,u=0;for(let r of series(i)){let run=r.runningAt??r.end;w+=lit(r.takenAt,run);a+=lit(run,r.end);u+=silent(r.takenAt,r.end)}return {a,w,u,e:Math.max(0,end-start-a-w-u)}}
// Shares are taken of the time when the loop was alive.
const K=()=>Math.max(0,end-start-silent(start,end));
function unionIn(list){let total=0,until=start;for(const [a,b] of list.map(w=>[Math.max(a0(w),start),Math.min(b0(w),end)]).filter(([a,b])=>b>a).sort((x,y)=>x[0]-y[0])){total+=Math.max(0,b-Math.max(a,until));until=Math.max(until,b)}return total}
const a0=w=>w.from,b0=w=>w.to;
const hisWait=()=>unionIn(D.waits.filter(w=>w.kind!=='stuck'));
function causesOf(benches){const total={};for(const e of D.empty)if(benches.includes(e.bench)){const t=clip(e.from,e.to);if(t)total[e.cause]=(total[e.cause]||0)+t}return Object.entries(total).sort((a,b)=>b[1]-a[1])}
function stateSummary(){
 let total={a:0,w:0,e:0,u:0};let rows=Array.from({length:6},(_,i)=>metrics(i+1));rows.forEach(x=>Object.keys(total).forEach(k=>total[k]+=x[k]));
 const ms=end-start,writers=rows[0].a+rows[1].a,his=hisWait();
 $('util').textContent=K()?Math.round(100*writers/(2*K()))+' %':'—';$('hisTotal').textContent=dur(his);$('waitTotal').textContent=dur(total.w);
 $('mergedTotal').textContent=D.pipelines.filter(p=>p.state==='merged'&&p.end>start&&p.end<=end).length;
 let tbody=$('metrics');tbody.replaceChildren();
 for(let [i,m] of ($('gate').checked?[...rows,metrics(7)]:rows).entries()){let tr=document.createElement('tr');let cells=[roles[i],null,dur(m.a),dur(m.w),dur(m.e),dur(m.u),(K()?Math.round(100*m.a/K())+' %':'—')];cells.forEach((v,j)=>{let td=document.createElement('td');if(j===1){const bar=document.createElement('div');bar.className='meter';for(const k of ['a','w','e','u']){let el=document.createElement('i');el.style.width=(100*m[k]/ms)+'%';el.style.background=COL[k];bar.append(el)}td.append(bar)}else td.textContent=v;tr.append(td)});tbody.append(tr)}
 showCauses();showTickets()
}
function showCauses(){
 const list=causesOf([1,2]).filter(([k])=>k!=='silent'&&k!=='stopped'),all=list.reduce((t,[,v])=>t+v,0),box=$('causes');box.replaceChildren();
 const main=list.find(([k])=>!['turn','nothing'].includes(k))||list[0],share=K()?all/(2*K()):0;
 $('headline').textContent=!K()?T('The loop was silent during this whole period.','La boucle était muette pendant toute cette période.'):!all?T('Both implementers were busy the whole time.','Les deux implémenteurs ont été occupés tout le temps.'):T('The implementers were empty '+Math.round(share*100)+' % of the time. Main cause: ','Les implémenteurs ont été vides '+Math.round(share*100)+' % du temps. Cause principale : ')+causes[main[0]].toLowerCase().replace('françois','François').replace(' pr',' PR')+T(' ('+Math.round(100*main[1]/all)+' % of the empty time).',' ('+Math.round(100*main[1]/all)+' % du temps vide).');
 for(const [k,v] of list){const row=el('div');row.className='cause';const sw=el('i');sw.className='swatch';sw.style.background=CAUSE[k];const bar=el('div');bar.className='meter';const fill=el('i');fill.style.width=100*v/all+'%';fill.style.background=CAUSE[k];bar.append(fill);const name=el('span');name.append(sw,causes[k]);row.append(name,bar,el('b',dur(v)));box.append(row)}
 const blame={};for(const e of D.empty)if(e.bench<3&&e.by&&clip(e.from,e.to))for(const b of e.by)blame[b]=(blame[b]||0)+clip(e.from,e.to);
 const top=Object.entries(blame).sort((a,b)=>b[1]-a[1]).slice(0,4);$('blame').textContent=top.length?T('PRs and tickets that held the others: ','PR et tickets qui retenaient les autres : ')+top.map(([n,v])=>n+' ('+dur(v)+')').join(', ')+'. '+T('Time of both benches added up.','Temps des deux postes additionné.'):'';
}
let shown=10;
function showTickets(){
 const body=$('tickets');body.replaceChildren();const list=D.pipelines.filter(p=>p.end>start&&p.start<end);
 for(const p of list.slice(0,shown)){
  const tr=el('tr');tr.tabIndex=0;if(pipeline===p.name)tr.className='on';
  const name=el('td');name.append(el('b',[p.ticket,p.pr?'#'+p.pr:null].filter(Boolean).join(' · ')));if(p.title)name.append(el('small',p.title.replace(/^T-\d{4}: /,'')));
  const bar=el('div');bar.className='meter';for(const [k,c] of [['work',COL.a],['launch',COL.w],['francois',WAIT.approval],['silent',COL.u],['other',COL.e]]){const i=el('i');i.style.width=100*p[k]/Math.max(1,p.total)+'%';i.style.background=c;bar.append(i)}
  const split=el('td');split.append(bar);
  const state={merged:T('Merged','Fusionné'),open:T('Open','Ouvert'),closed:T('Closed','Fermé'),'no PR':T('No PR yet','Pas de PR'),back:T('Sent back','Renvoyé')}[p.state==='no PR'&&p.sentBack?'back':p.state];
  tr.append(name,el('td',state),el('td',dur(p.total)),split,el('td',dur(p.work)),el('td',p.francois?dur(p.francois):'–'),el('td',String(p.fixes)),el('td',String(p.failedReviews+p.failedGates)));
  const go=()=>{selectPipeline(p.name);$('traceShell').scrollIntoView({block:'center',behavior:'smooth'})};tr.onclick=go;tr.onkeydown=ev=>{if(ev.key==='Enter')go()};body.append(tr)
 }
 $('more').hidden=list.length<=shown;$('more').textContent=T('Show all ','Tout afficher : ')+list.length
}
function drawLabel(host,i,y){let full=laneName(i),m=i?metrics(i):null,label=node('text',{x:8,y:y+14,class:'tracklabel','aria-label':full},i?abbrev[i-1]:full);label.append(node('title',{},full));host.append(label,node('text',{x:8,y:y+31,class:'trackmetric'},i?(K()?Math.round(100*m.a/K()):0)+' % '+T('active','actif'):T('asked','sollicité')))}
function render(){
  layout=computeLayout();sync();stateSummary();svg.replaceChildren();
  const {W,L,P,H,top,row,lanes}=layout,Y=i=>top+i*row+5,barH=Math.min(34,row-6);
  svg.setAttribute('viewBox','0 0 '+W+' '+H);svg.style.width=W+'px';svg.style.height=H+'px';svg.style.aspectRatio='auto';
  append('title',{id:'graphTitle'},T('Timeline from ','Frise des postes de ')+fmt(start)+' – '+fmt(end));
  let defs=append('defs'),marker=node('marker',{id:'head',markerWidth:6,markerHeight:6,refX:4,refY:3,orient:'auto',markerUnits:'strokeWidth'});marker.append(node('path',{d:'M0 0 L6 3 L0 6 Z',fill:'#8ad6f1'}));defs.append(marker);
  const tickOptions=[1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,900000,1800000,3600000,7200000,10800000,21600000];
  const step=tickOptions.find(t=>(end-start)/t<=Math.max(2,P/76))||43200000;
  append('rect',{x:0,y:0,width:W,height:H,fill:'#111a24'});append('text',{x:8,y:25,class:'trackheader'},T('BENCHES','POSTES'));
  for(let t=Math.ceil(start/step)*step;t<=end;t+=step){let x=timeX(t);append('line',{x1:x,y1:36,x2:x,y2:H-20,stroke:'#354351','stroke-dasharray':'3 5'});append('text',{x,y:29,'text-anchor':x>W-50?'end':'middle',class:'axis'},step<60000?fmt(t):short(t))}
  for(let i=0;i<=lanes;i++){let y=Y(i);append('rect',{x:0,y:y-5,width:W,height:row,fill:i%2?'#192430':'#151f29','fill-opacity':.6});drawLabel(svg,i,y);if(!i)continue;let bg=append('rect',{x:L,y:y+1,width:P,height:barH,rx:4,fill:COL.e,class:'empty',tabindex:'0','aria-label':laneName(i)+' · '+T('empty','vide')});bg.addEventListener('click',ev=>{if(drag?.moved||Date.now()<suppressClickUntil)return;selectEmpty(i,pointTime(ev))})}
  for(let t=Math.ceil(start/step)*step;t<=end;t+=step){let x=timeX(t);append('line',{x1:x,y1:top,x2:x,y2:H-30,stroke:'#9baabc','stroke-opacity':.16,'pointer-events':'none'})}
  const lookup=new Map(D.runs.map(r=>[r.key,r]));
  // The causes sit in the lower part of the bench, so that an empty bench still looks empty.
  for(let e of D.empty){
    if(e.bench>lanes||CAUSE[e.cause]===COL.e)continue;let l=Math.max(e.from,start),h=Math.min(e.to,end),width=(h-l)/(end-start)*P;if(width<.5)continue;
    let seg=append('rect',{x:timeX(l),y:Y(e.bench)+1,width,height:barH,fill:CAUSE[e.cause],'fill-opacity':e.cause==='turn'||e.cause==='limit'?.5:.75,class:'empty'});
    seg.append(node('title',{},causes[e.cause]));seg.addEventListener('click',ev=>{if(drag?.moved||Date.now()<suppressClickUntil)return;selectEmpty(e.bench,pointTime(ev))});
  }
  const rows=[];
  for(let w of D.waits){
    let k=rows.findIndex(until=>until<=w.from);if(k<0)k=rows.length;rows[k]=w.to;w.row=k%4;lookup.set(w.key,{...w,takenAt:w.from,end:w.to,role:'francois'});
    let l=Math.max(w.from,start),h=Math.min(w.to,end);if(h<=l)continue;
    let x=timeX(l),width=Math.max(2,timeX(h)-x),hh=(barH-3)/4,dim=pipeline&&w.pipeline!==pipeline;
    let rect=append('rect',{x,y:Y(0)+1+w.row*(hh+1),width,height:hh,rx:2,fill:WAIT[w.kind],class:'bar'+(dim?' dimmed':''),tabindex:'0',role:'button','aria-label':waitKinds[w.kind]+' #'+w.pr});
    let say='#'+w.pr+' · '+waitKinds[w.kind]+'\n'+fmt(w.from)+' — '+fmt(w.to)+' · '+dur(w.to-w.from);
    rect.append(node('title',{},say));rect.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil){ev.stopPropagation();selectWait(w)}});
    rect.addEventListener('pointerenter',ev=>{if(ev.pointerType!=='touch')showTip(ev,say)});rect.addEventListener('pointerleave',hideTip);
  }
  for(let r of D.runs){
    let i=slot(r);if(!i||i>lanes)continue;
    let parts=r.runningAt?[[r.takenAt,r.runningAt,'w'],[r.runningAt,r.end,'a']]:[[r.takenAt,r.end,'w']];
    for(let [a,b,k] of parts){
      let l=Math.max(a,start),h=Math.min(b,end);if(h<=l)continue;
      let x=timeX(l),width=Math.max(1,timeX(h)-x),y=Y(i),state=k==='a'?T('Active','Actif'):T('Waiting for launch','Attente de lancement');
      let dim=pipeline&&!pipelineMatches(r),sel=selected?.key===r.key&&selected?.state===k,klass='bar'+(dim?' dimmed':pipeline?' pipeline':'');
      let rect=append('rect',{x,y:y+1,width,height:barH,rx:Math.min(3,width/2),fill:COL[k],class:klass,stroke:sel?'#fff':(r.result==='failed'?'#ff8088':'#203847'),'stroke-width':sel?2:width<5?0:1,tabindex:'0',role:'button','aria-label':state+' '+runName(r)+' '+fmt(a)+' — '+fmt(b),'data-run':r.key,'data-pipeline':pipelineKey(r)});
      rect.append(node('title',{},state+' · '+runName(r)+' · '+dur(b-a)));
      rect.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil){ev.stopPropagation();selectRun(r,k,a,b)}});
      rect.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();selectRun(r,k,a,b)}});
      rect.addEventListener('pointerenter',ev=>{if(ev.pointerType!=='touch')showTip(ev,state+' · '+runName(r)+'\n'+fmt(a)+' — '+fmt(b)+' · '+dur(b-a))});
      rect.addEventListener('pointermove',ev=>{if(ev.pointerType!=='touch')placeTip(ev)});rect.addEventListener('pointerleave',hideTip);
      rect.addEventListener('pointerdown',ev=>startPress(ev,r,k,a,b));
      rect.addEventListener('contextmenu',ev=>{if(press||Date.now()<suppressClickUntil)ev.preventDefault()});
      if(width>38){let p=pipelineInfo(r),txt=width>=110?runName(r):p?.pr?'#'+p.pr:p?.ticket||r.pipeline;append('text',{x:x+width/2,y:y+barH*.59,'text-anchor':'middle',class:'barlabel '+(k==='w'?'wait':'')+(dim?' dimmed':'')},txt.length*7+10<=width?txt:'')}
    }
  }
  // Beyond a few hours the arrows of all pipelines hide the bars: then only the chosen one keeps them.
  if($('dep').checked&&((end-start)/timeZoom<=3*3600000||pipeline)){
    for(let e of D.edges){
      let a=lookup.get(e.from??e.wait),b=lookup.get(e.to);if(!a||!b||(pipeline&&b.pipeline!==pipeline)||slot(a)>lanes||slot(b)>lanes||a.end<start||b.takenAt>end)continue;
      let x1=clamp(timeX(a.end),L,L+P),x2=clamp(timeX(b.takenAt),L,L+P),y1=Y(slot(a))+barH+1,y2=Y(slot(b))+3,mid=(x1+x2)/2;
      let d=Math.abs(y1-y2)<4?'M'+x1+' '+y1+' Q'+mid+' '+(y1+16)+' '+x2+' '+y2:'M'+x1+' '+y1+' C'+mid+' '+y1+' '+mid+' '+y2+' '+x2+' '+y2;
      const dim=pipeline&&!pipelineMatches(a)&&!pipelineMatches(b),sel=selectedEdge===e;
      let n=append('path',{d,class:'arrow'+(dim?' dimmed':'')+(sel?' selected':''),'marker-end':'url(#head)','stroke-width':sel?3:1.6});n.append(node('title',{},edgeLabel(e)));
      let hit=append('path',{d,class:'arrow-hit',tabindex:'0',role:'button','aria-label':T('Dependency: ','Dépendance : ')+edgeLabel(e)+' '+runName(a)+' → '+runName(b)});
      hit.append(node('title',{},edgeLabel(e)));hit.addEventListener('click',ev=>{if(!drag?.moved&&Date.now()>=suppressClickUntil){ev.stopPropagation();selectDependency(e,a,b)}});hit.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();selectDependency(e,a,b)}});
      hit.addEventListener('pointerenter',ev=>{if(ev.pointerType!=='touch')showTip(ev,edgeLabel(e)+'\n'+runName(a)+' → '+runName(b))});hit.addEventListener('pointerleave',hideTip)
    }
  }
  for(let q of D.silences){let l=Math.max(q.from,start),h=Math.min(q.to,end);if(h<=l)continue;let x=timeX(l),width=timeX(h)-x;
    append('rect',{x,y:Y(1)-5,width,height:row*lanes,fill:q.wanted?'#1b2530':'#3a1c25','fill-opacity':.82,'pointer-events':'none'});
    let text=causes[q.wanted?'stopped':'silent']+' · '+dur(q.to-q.from);if(text.length*7<width)append('text',{x:x+width/2,y:Y(1)+row*lanes/2,'text-anchor':'middle',class:'axis','pointer-events':'none'},text)}
  if(cursor!==null&&cursor>=start&&cursor<=end){let x=timeX(cursor);append('line',{x1:x,y1:38,x2:x,y2:H-16,stroke:'#fff','stroke-width':1.4,'stroke-dasharray':'5 3','pointer-events':'none'});append('text',{x:clamp(x,L+45,W-50),y:H-7,'text-anchor':'middle',class:'axis'},fmt(cursor))}
  append('line',{x1:L,y1:36,x2:L,y2:H-24,stroke:'#708799','stroke-width':1});
  overlay.setAttribute('viewBox','0 0 '+L+' '+H);overlay.replaceChildren();overlay.append(node('rect',{x:0,y:0,width:L,height:H,fill:'#111a24'}),node('text',{x:8,y:25,class:'trackheader'},T('BENCHES','POSTES')));for(let i=0;i<=lanes;i++){let y=Y(i);overlay.append(node('rect',{x:0,y:y-5,width:L,height:row,fill:i%2?'#192430':'#151f29'}));drawLabel(overlay,i,y)}
  syncOverlay();updateScrollControl()
}
function pointTime(ev){let b=svg.getBoundingClientRect();return timeAtX((ev.clientX-b.left)*layout.W/b.width)}
function showTip(ev,txt){tip.textContent=txt;tip.style.whiteSpace='pre-line';tip.classList.add('show');placeTip(ev)}
function placeTip(ev){tip.style.left=Math.max(6,Math.min(innerWidth-tip.offsetWidth-8,ev.clientX+10))+'px';tip.style.top=Math.max(6,Math.min(innerHeight-tip.offsetHeight-8,ev.clientY+15))+'px'}
function hideTip(){tip.classList.remove('show')}
function el(tag,txt){let e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;return e}
function addDL(dl,k,v){let dd=el('dd');if(typeof v==='string')dd.textContent=v;else dd.append(v);dl.append(el('dt',k),dd)}
function link(text,href){let e=el('a',text);e.href=href;e.target='_blank';e.rel='noopener';return e}
function addPipelineLinks(dl,r,prefix=''){let p=pipelineInfo(r);if(!p)return;if(p.pr)addDL(dl,prefix+'PR',link('#'+p.pr,REPO+p.pr));if(p.ticket)addDL(dl,prefix+T('Ticket','Ticket'),p.ticket);}

function openDialog(title){$('dialogTitle').textContent=title;const dst=$('dialogBody');dst.replaceChildren(...Array.from($('detailBody').childNodes).map(x=>x.cloneNode(true)));const dialog=$('ticketDialog');if(!dialog.open){if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','')}hideTip()}
function defaultDetail(){ $('detailBody').replaceChildren(el('p',T('Select a block to highlight the whole pipeline. Long press opens details. Select an arrow to inspect the observed handoff.','Sélectionne un bloc pour mettre en évidence tout son pipeline. Un appui long ouvre son détail. Sélectionne une flèche pour inspecter le passage de relais observé.'))) }
function selectRun(r,k,a,b,modal=false){
 cursor=clamp(a,start,end);selected={key:r.key,state:k};selectedEdge=null;pipeline=pipelineKey(r);let body=$('detailBody');body.replaceChildren(el('p',(k==='a'?T('Active','Actif'):T('Waiting for launch','Attente de lancement'))+' · '+labels[r.role]+' · '+runName(r)));
 let dl=el('dl');addDL(dl,'Pipeline',runName(r));addPipelineLinks(dl,r);addDL(dl,T('Bench','Poste'),laneName(slot(r)));addDL(dl,T('Duration','Durée'),dur(b-a));addDL(dl,T('Start','Début'),fmt(a));addDL(dl,T('End','Fin'),fmt(b)+(r.result==='in_progress'?T(' (still running)',' (en cours)'):''));addDL(dl,T('Outcome','Résultat'),resultLabel(r));if(r.why)addDL(dl,T('Reason','Raison'),whyLabel(r));
 for(let e of D.edges.filter(e=>(e.from??e.wait)===r.key||e.to===r.key))addDL(dl,e.to===r.key?T('Follows','Suit'):T('Precedes','Précède'),edgeLabel(e));body.append(dl);body.append(el('p',T('Only identifiers and links are shared; timings from the historical event journal are rounded to the second. GitHub may require sign-in.','Seuls les identifiants et les liens sont partagés ; les horodatages du journal historique sont arrondis à la seconde. GitHub peut demander une connexion.')));render();if(modal)openDialog(T('Block details','Détail du bloc'))
}
function selectDependency(e,a,b){
 selected=null;selectedEdge=e;pipeline=pipelineKey(b);cursor=clamp(b.takenAt,start,end);let body=$('detailBody');body.replaceChildren(el('p',edgeLabel(e)));
 let dl=el('dl');addDL(dl,T('Source event','Événement source'),labels[a.role]+' · '+runName(a)+' · '+T('ended ','fin ')+fmt(a.end));addPipelineLinks(dl,a,T('Source ','Source '));addDL(dl,T('Destination event','Événement destination'),labels[b.role]+' · '+runName(b)+' · '+T('reserved ','prise ')+fmt(b.takenAt));if(a.pipeline!==b.pipeline)addPipelineLinks(dl,b,T('Destination ','Destination '));addDL(dl,T('Observed delay','Délai observé'),dur(b.takenAt-a.end));body.append(dl);
 body.append(el('p',e.kind==='scope_release'?T('A file-scope waiting relationship was recorded before the next pipeline started.','Une attente de fichiers a été observée avant le démarrage du pipeline suivant.'):T('Two observed timestamps within the same pipeline establish this sequence; the delay is not proof of CPU causality.','Deux horodatages observés dans le même pipeline établissent cet enchaînement ; le délai ne prouve pas une causalité CPU.')));render();openDialog(T('Dependency details','Lien de dépendance'))
}
function selectPipeline(key){pipeline=key||null;selected=null;selectedEdge=null;if(!pipeline){defaultDetail();render();return}
 let runs=D.runs.filter(pipelineMatches).sort((a,b)=>a.takenAt-b.takenAt);let body=$('detailBody');body.replaceChildren(el('p','Pipeline '+(runs.length?runName(runs[0]):pipeline)+' · '+runs.length+' '+T('recorded events','événements enregistrés')));let dl=el('dl');if(runs.length)addPipelineLinks(dl,runs[0]);for(let r of runs)addDL(dl,labels[r.role],fmt(r.takenAt)+' — '+fmt(r.end)+' · '+resultLabel(r));body.append(dl);render()}
function selectWait(w){selected=null;selectedEdge=null;pipeline=w.pipeline;cursor=w.from;const body=$('detailBody'),dl=el('dl');body.replaceChildren(el('p',waitKinds[w.kind]));
 addDL(dl,'PR',link('#'+w.pr,REPO+w.pr));addDL(dl,T('Start','Début'),fmt(w.from));addDL(dl,T('End','Fin'),w.open?T('still waiting','toujours en attente'):fmt(w.to));addDL(dl,T('Duration','Durée'),dur(w.to-w.from));
 const held=Math.max(0,...D.empty.filter(e=>e.cause==='francois'&&e.by.includes('#'+w.pr)&&e.from<w.to&&e.to>w.from).map(e=>e.tickets));if(held)addDL(dl,T('Tickets held meanwhile','Tickets retenus pendant ce temps'),String(held));
 body.append(dl);render()}
function selectEmpty(i,t){selected=null;selectedEdge=null;cursor=t;const e=D.empty.find(e=>e.bench===i&&e.from<=t&&e.to>t),body=$('detailBody'),dl=el('dl');
 body.replaceChildren(el('p',laneName(i)+' · '+T('empty','vide')));
 if(e){addDL(dl,T('Cause','Cause'),causes[e.cause]);if(e.by)addDL(dl,T('Held by','Retenu par'),e.by.join(', '));if(e.tickets)addDL(dl,T('Ready tickets held','Tickets prêts retenus'),String(e.tickets));addDL(dl,T('Start','Début'),fmt(e.from));addDL(dl,T('End','Fin'),fmt(e.to));addDL(dl,T('Duration','Durée'),dur(e.to-e.from));body.append(dl)}render()}
// The graph owns two-finger pinch only. One-finger touchstart/move are passive in
// practice (no preventDefault), so the scrollport and page keep native movement.
function pinchMetrics(touches){
 const a=touches[0],b=touches[1],bounds=sc.getBoundingClientRect();
 return {distance:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)),
   midpoint:clamp((a.clientX+b.clientX)/2-bounds.left,pinned?layout.L:0,layout.viewport)};
}
function beginPinch(ev){
 if(ev.touches.length!==2){if(ev.touches.length>2)finishPinch();return}
 cancelPress();drag=null;hideTip();
 const m=pinchMetrics(ev.touches);pinchGesture={distance:m.distance,zoom:timeZoom,anchor:timeAtX(sc.scrollLeft+m.midpoint)};
 suppressClickUntil=Date.now()+1000;
 if(ev.cancelable)ev.preventDefault();
}
function movePinch(ev){
 if(!pinchGesture||ev.touches.length!==2)return;
 const m=pinchMetrics(ev.touches),gesture=pinchGesture;
 if(ev.cancelable)ev.preventDefault();
 const next=clamp(gesture.zoom*m.distance/gesture.distance,1,128);
 if(Math.abs(timeZoom-next)>0.0001){timeZoom=next;render()}
 sc.scrollLeft=clamp(timeX(gesture.anchor)-m.midpoint,0,scrollMax());updateScrollControl();
 suppressClickUntil=Date.now()+1000;
}
function finishPinch(ev){
 if(pinchGesture&&(!ev||ev.type==='touchcancel'||ev.touches.length!==2)){
  pinchGesture=null;suppressClickUntil=Date.now()+350;
 }
}
function cancelPress(){if(press){clearTimeout(press.timer);press=null}}
function startPress(ev,r,k,a,b){if(pinchGesture||ev.pointerType==='mouse'||ev.isPrimary===false||ev.button!==0)return;cancelPress();const p={id:ev.pointerId,x:ev.clientX,y:ev.clientY};press=p;p.timer=setTimeout(()=>{if(press!==p)return;press=null;suppressClickUntil=Date.now()+1000;selectRun(r,k,a,b,true)},550)}
function movePress(ev){if(press&&ev.pointerId===press.id&&Math.hypot(ev.clientX-press.x,ev.clientY-press.y)>8)cancelPress()}
function syncOverlay(){overlay.toggleAttribute('hidden',!pinned);if(layout){overlay.style.width=layout.L+'px';overlay.style.height=layout.H+'px'}}
function togglePin(){pinned=!pinned;const button=$('pinLabels');button.setAttribute('aria-pressed',String(pinned));button.setAttribute('aria-label',pinned?T('Unpin benches','Désépingler la colonne des postes'):T('Pin benches','Épingler la colonne des postes'));button.textContent=pinned?T('Benches pinned','Postes épinglés'):T('Pin benches','Épingler les postes');syncOverlay();updateScrollControl()}
function updateScrollControl(){
 const slider=$('scrollPosition'),max=scrollMax();slider.max=Math.round(max);slider.value=Math.round(sc.scrollLeft);$('scrollControl').classList.toggle('visible',max>1);$('scrollPercent').textContent=(max?Math.round(100*sc.scrollLeft/max):0)+' %';
 if(!layout)return;const a=timeAtX(sc.scrollLeft+(pinned?layout.L:0)),b=timeAtX(sc.scrollLeft+layout.viewport),per100=(end-start)/layout.P*100;
 const unit=per100>=60000?dec((per100/60000).toFixed(1))+' min':dec((per100/1000).toFixed(per100<10000?1:0))+' s';
 $('zoomReadout').textContent='×'+dec(timeZoom.toFixed(timeZoom===Math.round(timeZoom)?0:1))+' · '+unit+'/100 px · '+T('Visible: ','Visible : ')+fmt(a)+'–'+fmt(b)+' ('+dur(b-a)+') · '+T('Selected period: ','Période choisie : ')+dur(end-start);
 $('panBack').disabled=sc.scrollLeft<1;$('panForward').disabled=sc.scrollLeft>=max-1;syncOverlay()
}
function ready(data){
 D=data;D.byName=new Map(D.pipelines.map(p=>[p.name,p]));start=Math.max(D.start,D.end-6*3600000);end=D.end;cursor=null;
 const sel=$('pipeline');let all=el('option',T('All pipelines','Tous les pipelines'));all.value='';sel.append(all);const ids=new Map();for(let r of D.runs.toReversed()){const key=pipelineKey(r);if(!ids.has(key))ids.set(key,r)}for(let [key,r] of ids){const option=el('option',[D.byName.get(key)?.ticket,D.byName.get(key)?.pr?'#'+D.byName.get(key).pr:null].filter(Boolean).join(' · ')||labels.planner);option.value=key;sel.append(option)}sel.onchange=()=>selectPipeline(sel.value);$('clear').onclick=()=>selectPipeline('');
 for(const [id,hours] of Object.entries(PERIODS))$(id).onclick=()=>range(D.end-hours*3600000,D.end);$('more').onclick=()=>{shown=1e9;showTickets()};$('back').onclick=()=>shiftPeriod(-.25);$('forward').onclick=()=>shiftPeriod(.25);
 $('fit').onclick=fit;$('zin').onclick=()=>zoomTo(1.6);$('zout').onclick=()=>zoomTo(1/1.6);$('panBack').onclick=()=>pan(-.6);$('panForward').onclick=()=>pan(.6);
 $('dep').onchange=$('gate').onchange=render;$('start').oninput=e=>range(Math.min(D.start+Number(e.target.value)*1000,end-60000),end);$('end').oninput=e=>range(start,Math.max(start+60000,Math.min(D.end,D.start+Number(e.target.value)*1000)));
 svg.addEventListener('wheel',ev=>{if(Math.abs(ev.deltaX)>Math.abs(ev.deltaY)||ev.shiftKey)return;ev.preventDefault();zoomTo(Math.exp(Math.sign(ev.deltaY)*-.18),ev.clientX-sc.getBoundingClientRect().left)},{passive:false});
 svg.addEventListener('pointerdown',ev=>{if(ev.pointerType!=='mouse'||ev.button!==0)return;drag={x:ev.clientX,scroll:sc.scrollLeft,moved:false}});
 window.addEventListener('pointermove',ev=>{movePress(ev);if(!drag)return;let dx=ev.clientX-drag.x;if(Math.abs(dx)>5)drag.moved=true;if(drag.moved){sc.scrollLeft=clamp(drag.scroll-dx,0,scrollMax());updateScrollControl()}});
 window.addEventListener('pointerup',()=>{cancelPress();setTimeout(()=>drag=null,50)});window.addEventListener('pointercancel',()=>{cancelPress();drag=null;hideTip()});window.addEventListener('scroll',cancelPress,{capture:true,passive:true});
 showProvenance();defaultDetail();
 $('pinLabels').onclick=togglePin;sc.addEventListener('click',ev=>{if(Date.now()<suppressClickUntil){ev.stopPropagation();return}if(!pinned||ev.detail===0)return;const x=ev.clientX-sc.getBoundingClientRect().left;if(x>=0&&x<layout.L){ev.stopPropagation()}},true);
 sc.addEventListener('touchstart',beginPinch,{passive:false});sc.addEventListener('touchmove',movePinch,{passive:false});window.addEventListener('touchend',finishPinch,{passive:true});window.addEventListener('touchcancel',finishPinch,{passive:true});sc.addEventListener('scroll',()=>{cancelPress();updateScrollControl()},{passive:true});$('scrollPosition').oninput=e=>{sc.scrollLeft=Number(e.target.value);updateScrollControl()};
 $('closeDialog').onclick=()=>{const dialog=$('ticketDialog');if(dialog.close)dialog.close();else dialog.removeAttribute('open')};
 const resize=()=>{if(layout&&Math.abs(sc.clientWidth-layout.viewport)>1){render()}else updateScrollControl()};window.addEventListener('resize',resize,{passive:true});if(typeof ResizeObserver==='function'){const observer=new ResizeObserver(resize);observer.observe(sc)}
 $('en').onclick=()=>switchLanguage('en');$('fr').onclick=()=>switchLanguage('fr');render()
}
function showProvenance(){
 $('provenance').textContent=D.runs.length+' '+T('runs','lancements')+' · '+D.edges.length+' '+T('handoffs','passages de relais')+' · '+fmt(D.start)+' – '+fmt(D.end)+T(' (Paris time).',' (heure de Paris).');
 const age=Date.now()-D.end;$('fresh').textContent=T('Updated ','Mis à jour ')+fmt(D.end)+(age>3*3600000?T(' · old data',' · données anciennes'):'');$('fresh').classList.toggle('old',age>3*3600000);
 $('noCauses').hidden=D.causesKnown}
function switchLanguage(next){
 if(next===lang)return;lang=next;document.documentElement.lang=lang;translatedLabels();
 for(let n of document.querySelectorAll('[data-fr]')){n.dataset.en??=n.textContent;n.textContent=lang==='fr'?n.dataset.fr:n.dataset.en}
 for(let n of document.querySelectorAll('[data-fr-aria]')){n.dataset.enAria??=n.getAttribute('aria-label');n.setAttribute('aria-label',lang==='fr'?n.dataset.frAria:n.dataset.enAria)}
 $('en').classList.toggle('selected',lang==='en');$('fr').classList.toggle('selected',lang==='fr');$('pipeline').firstChild.textContent=T('All pipelines','Tous les pipelines');
 const button=$('pinLabels');button.textContent=pinned?T('Benches pinned','Postes épinglés'):T('Pin benches','Épingler les postes');button.setAttribute('aria-label',pinned?T('Unpin benches','Désépingler les postes'):T('Pin benches','Épingler les postes'));
 showProvenance();if(pipeline)selectPipeline(pipeline);else defaultDetail();render()
}
// A copy of the page can carry its data inside; the published one reads the file next to it.
const inline=$('data');
(inline?Promise.resolve(JSON.parse(inline.textContent)):fetch('data.json',{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json()})).then(ready).catch(e=>{document.body.textContent=T('Unable to load timeline: ','Impossible de charger la trace : ')+e.message});
