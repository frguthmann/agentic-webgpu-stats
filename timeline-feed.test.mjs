import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { project, validate } from './timeline.mjs';

const context={Date,setTimeout,clearTimeout,AbortController};
runInNewContext(readFileSync('site/timeline/feed.js','utf8'),context);
const now=1_798_000_000_000, data=(end,observed)=>{
  const snapshots=observed===null?[]:[{at:observed,state:{runs:{}},subject:''}];
  return project(snapshots,end);
};
const older=data(now,now-2000),newer=data(now+60000,now+59000);
const staleObservation=data(now+120000,now-3000);
const run=(fast,hourly,signal,seen=[])=>context.loadTimelineProjection(validate,signal,async(url,options)=>{
  seen.push({url,options});
  const result=url.includes('raw.githubusercontent.com')?fast:hourly;
  if(result==='abort'){await new Promise((_,reject)=>{if(options.signal.aborted)reject(Error('aborted'));else options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true})});}
  if(result instanceof Error)throw result;
  if(result===null)return {ok:false,status:404};
  return {ok:true,json:async()=>result};
},now);
let seen=[];
let result=await run(newer,older,undefined,seen);
assert.equal(result.source,'fast');assert.equal(result.data.end,newer.end);
assert.ok(seen.some(({url})=>url.startsWith('https://raw.githubusercontent.com/frguthmann/agentic-webgpu-stats/timeline-live/timeline.json?minute=')));
assert.ok(seen.every(({options})=>options.credentials==='omit'&&options.cache==='no-store'));
assert.equal((await run(older,newer)).source,'hourly');
assert.equal((await run(staleObservation,older)).source,'hourly');
assert.equal((await run(newer,newer)).source,'fast');
assert.equal((await run(null,older)).source,'hourly');
assert.equal((await run({...newer,private:'forbidden'},older)).source,'hourly');
assert.equal((await run(newer,new Error('network'))).source,'fast');
assert.equal(context.compareTimeline(staleObservation,older)<0,true);
assert.equal(context.compareTimeline(older,newer)<0,true);
await assert.rejects(run(null,null),/No valid timeline endpoint/);
const detail=d=>({version:d.bench7Since===undefined?1:2,generatedAt:new Date(d.end).toISOString(),from:d.start,to:d.observedThrough??d.start,causesKnown:true,runs:{},edges:[],waits:[],empty:[],pipelines:[]});
const pair=async(fastDetail,hourlyDetail)=>context.loadTimelineProjection(validate,undefined,async url=>({ok:true,json:async()=>url.includes('insights.json')?(url.includes('raw.githubusercontent.com')?fastDetail:hourlyDetail):url.includes('raw.githubusercontent.com')?newer:older}),now);
assert.equal((await pair(detail(newer),detail(older))).insights.generatedAt,detail(newer).generatedAt);
assert.equal((await pair(detail(older),detail(older))).insights,null,'CDN mismatch never attaches stale aliases');
assert.equal((await pair(null,detail(older))).insights,null,'hourly details never attach to a faster generation');
const abort=new AbortController();setTimeout(()=>abort.abort(),10);
assert.equal((await run('abort',older,abort.signal)).source,'hourly');
console.log('Fast/hourly feed fixtures passed (newest observation, strict schema, CORS URL, fallback, abort, no stale downgrade).');


// A branch lookup can be stale even with the minute query. Resolve the
// branch head from the public ref API and read both files from that commit.
const sha='a'.repeat(40),nextSha='b'.repeat(40);
const ref=sha=>({ref:'refs/heads/timeline-live',object:{type:'commit',sha}});
const response=value=>({ok:true,json:async()=>value});
const pinned=({pointer=ref(sha),committed=newer,details=detail(newer),fallback=older,hourly=older,timer=setTimeout}={})=>{
  const vm={Date,setTimeout:timer,clearTimeout,AbortController},calls=[];
  runInNewContext(readFileSync('site/timeline/feed.js','utf8'),vm);
  const load=(at=now,signal)=>vm.loadTimelineProjection(validate,signal,async(url,options)=>{
    calls.push({url,options});
    assert.equal(options.credentials,'omit');
    if(url.startsWith('https://api.github.com/')){
      assert.ok(url.endsWith('/git/ref/heads/timeline-live'));
      if(typeof pointer==='function')return pointer({url,options,at});
      return response(pointer);
    }
    const match=url.match(/\/([0-9a-f]{40})\/(timeline|insights)\.json$/);
    if(match){
      assert.ok([sha,nextSha].includes(match[1]));
      if(match[2]==='insights')return response(typeof details==='function'?details(match[1]):details);
      if(committed===null)return {ok:false,status:404};
      return response(typeof committed==='function'?committed(match[1]):committed);
    }
    if(url.includes('/timeline-live/'))return response(url.includes('insights.json')?detail(fallback):fallback);
    return response(url.includes('insights.json')?detail(hourly):hourly);
  },at);
  const apiCalls=()=>calls.filter(x=>x.url.startsWith('https://api.github.com/'));
  const branchCalls=()=>calls.filter(x=>x.url.includes('/timeline-live/'));
  return {load,calls,apiCalls,branchCalls};
};
const latest=data(now+180000,now+179000);
const resolved=pinned({
  pointer:({at})=>response(ref(at>=now+180000?nextSha:sha)),
  committed:id=>id===sha?newer:latest,
  details:id=>detail(id===sha?newer:latest),
});
result=await resolved.load();
assert.equal(result.source,'fast');assert.equal(result.data.end,newer.end);
assert.equal(result.insights.generatedAt,detail(newer).generatedAt);
assert.equal(resolved.branchCalls().length,0,'a stale moving raw branch is not used when the ref resolves');
assert.ok(resolved.calls.some(({url})=>url.endsWith('/'+sha+'/timeline.json')));
assert.ok(resolved.calls.some(({url})=>url.endsWith('/'+sha+'/insights.json')));
assert.equal((await resolved.load(now+60000)).data.end,newer.end);
assert.equal(resolved.apiCalls().length,1,'ordinary page polls share the cached public ref');
assert.equal((await resolved.load(now+180000)).data.end,latest.end);
assert.equal(resolved.apiCalls().length,2);
assert.ok(resolved.calls.some(({url})=>url.endsWith('/'+nextSha+'/insights.json')));
const simultaneous=pinned();
await Promise.all([simultaneous.load(),simultaneous.load()]);
assert.equal(simultaneous.apiCalls().length,1,'overlapping refreshes share one ref lookup');
assert.equal((await pinned({committed:staleObservation}).load()).source,'hourly','an immutable but older observation cannot win');
assert.equal((await pinned({details:detail(older)}).load()).insights,null,'pinned insights still require a matching generation');
for(const pointer of [ref('a'.repeat(39)),ref(['a'.repeat(40)]),{...ref(sha),ref:'refs/heads/main'},{...ref(sha),object:{type:'blob',sha}},null]){
  const invalid=pinned({pointer,fallback:newer});
  assert.equal((await invalid.load()).data.end,newer.end);
  assert.equal(invalid.branchCalls().length,2,'a malformed ref uses both moving-branch files');
  assert.equal(invalid.calls.some(({url})=>url.includes('/'+sha+'/')),false);
}
for(const pointer of [()=>{throw Error('network')},()=>({ok:true,json:async()=>{throw Error('invalid JSON')}})]){
  const failed=pinned({pointer,fallback:newer});
  assert.equal((await failed.load()).data.end,newer.end);
  await failed.load(now+180000);
  assert.equal(failed.apiCalls().length,1,'ref failure backs off instead of polling the API');
}
for(const status of [403,429]){
  const limited=pinned({pointer:()=>({ok:false,status}),fallback:newer});
  assert.equal((await limited.load()).data.end,newer.end);
  await limited.load(now+600000);
  assert.equal(limited.apiCalls().length,1,'rate-limit responses back off for an hour');
}
const missingCommit=pinned({committed:null,fallback:newer});
assert.equal((await missingCommit.load()).data.end,newer.end,'a missing immutable snapshot uses the moving branch');
assert.equal(missingCommit.calls.some(({url})=>url.endsWith('/'+sha+'/insights.json')),false);
const staleCommit=pinned({committed:{...newer,private:'forbidden'},fallback:staleObservation});
assert.equal((await staleCommit.load()).source,'hourly','fallback keeps the newer journal observation');
const refTimedOut=pinned({pointer:()=>new Promise(()=>{}),timer:fn=>setTimeout(fn,1),fallback:newer});
assert.equal((await refTimedOut.load()).data.end,newer.end,'the bounded ref lookup does not block fallback');
assert.ok(refTimedOut.apiCalls()[0].options.signal.aborted);
const refAborted=pinned({pointer:()=>new Promise(()=>{}),fallback:newer});
const pageAbort=new AbortController(),cancelled=refAborted.load(now,pageAbort.signal);
pageAbort.abort();
assert.equal((await cancelled).source,'hourly','outer cancellation releases the stalled ref lookup');
assert.equal(refAborted.branchCalls().length,0,'an aborted page request does not start a new branch fetch');
assert.ok(refAborted.apiCalls()[0].options.signal.aborted);
console.log('Pinned feed fixtures passed (stale branch, same-commit pairing, ref caching, timeout, rate limits, validation and fallback).');

// Exercise the real timeline entry script with a small deterministic DOM
// adapter. No network or browser dependency is needed for the feed workflow.
const page=readFileSync('site/timeline/index.html','utf8');
class Element {
  constructor(tag='div'){this.tag=tag;this.dataset={};this.children=[];this.style={};this.attributes={};this.textContent='';this.value='';this.checked=false;this.open=false;this.events=new Map();const classes=new Set();this.classList={toggle:(k,on)=>on?classes.add(k):classes.delete(k),contains:k=>classes.has(k),add:k=>classes.add(k),remove:k=>classes.delete(k)}}
  append(...children){for(const node of children){if(typeof node==='string'){this.textContent+=node;continue}if(node.tag==='fragment'){this.append(...node.children);continue}node.parent=this;this.children.push(node)}}
  replaceChildren(...children){this.children=[];this.append(...children)}
  setAttribute(k,v){this.attributes[k]=String(v)}
  removeAttribute(k){delete this.attributes[k]}
  toggleAttribute(k,on){if(on)this.setAttribute(k,'');else this.removeAttribute(k)}
  addEventListener(k,f){this.events.set(k,f)}
  get firstChild(){return this.children[0]}
  get nextElementSibling(){return this.parent?.children[this.parent.children.indexOf(this)+1]}
  before(node){if(node.parent)node.parent.children.splice(node.parent.children.indexOf(node),1);this.parent.children.splice(this.parent.children.indexOf(this),0,node);node.parent=this.parent}
}
const ids=Object.fromEntries([...page.matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,new Element()]));
assert.ok(ids.rangePresets&&ids.periodRange&&ids.traceShell);
const card=new Element();card.append(ids.rangePresets,ids.periodRange,ids.traceShell);
ids.gate.checked=ids.dep.checked=true;
const sc=ids.traceScroll;sc.clientWidth=320;
let scrollLeft=0;
Object.defineProperties(sc,{
  scrollWidth:{get:()=>Math.max(sc.clientWidth,Math.round(parseFloat(ids.timeline.style.width)||0))},
  scrollLeft:{get:()=>scrollLeft,set:n=>{scrollLeft=Math.max(0,Math.min(n,sc.scrollWidth-sc.clientWidth))}},
});
let mobile=true;
const ui={console,document:{getElementById:id=>ids[id],createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag),createDocumentFragment:()=>new Element('fragment'),visibilityState:'visible'},window:{addEventListener(){},matchMedia:()=>({matches:mobile})}};
runInNewContext(readFileSync('site/timeline/feed.js','utf8'),ui);
runInNewContext(readFileSync('site/timeline/insights.js','utf8'),ui);
runInNewContext(readFileSync('site/timeline/gates.js','utf8'),ui);
// Skip only the automatic fetch; ready() exercises the same UI entry point.
const app=readFileSync('site/timeline/app.js','utf8').replace(/\nbootTimeline\(\);\s*$/,'');
runInNewContext(app,ui);
const H=3600000, origin=now-8*H;
ui.fixture={
  start:origin,end:now,observedThrough:now,edges:[],observations:[],
  pipelines:[{alias:'P01',ticket:'T-0001'}],
  runs:[1,2].map(bench=>({id:'E0'+bench,key:'E0'+bench,bench,role:'write',pipeline:'P01',takenAt:origin+2*H,runningAt:origin+2*H,end:origin+3*H,result:'done'})),
  unknown:[1,2,3,4,5,6].map(bench=>({bench,start:origin+2.5*H,end:origin+2.75*H})),
};
const read=code=>runInNewContext(code,ui);
read('ready(fixture)');
assert.equal(ids.rangePresets.nextElementSibling,ids.traceShell,'mobile range controls are immediately above graph');
ids.h6.onclick();
assert.equal(read('end-start'),6*H);
assert.equal(read('timeZoom'),1);
assert.equal(sc.scrollWidth,sc.clientWidth,'6h fits in mobile scrollport');
assert.equal(sc.scrollLeft,0);
const firstLabel=()=>read('visibleLabels.find(([i])=>i===11)[1].textContent');
assert.equal(firstLabel(),'≤ 13 %','fit displays the whole selected period');
const summary=ids.activeTotal.textContent;
read('zoomTo(12*(layout.viewport-layout.L)/layout.P,layout.L)');
assert.equal(firstLabel(),'≤ 100 %','fully green visible half-hour is 100%, even though the six-hour period is not');
assert.equal(ids.activeTotal.textContent,summary,'selected-period summary remains stable when zoomed');
const updatedNode=read('visibleLabels.find(([i])=>i===11)[1]');
assert.equal(read('visibleLabels.filter(([i])=>i===11).every(([,n])=>n.textContent==="≤ 100 %")'),true,'both pinned and inline labels match');
read('sc.scrollLeft=timeX(start+30*60000)-layout.L;updateScrollControl()');
assert.equal(firstLabel(),'≤ 50 %','panning includes explicit unknown coverage rather than counting it as active');
assert.equal(read('visibleLabels.find(([i])=>i===11)[1]'),updatedNode,'scroll updates do not rebuild SVG');
read('sc.scrollLeft=timeX(start+2*HOUR)-layout.L;updateScrollControl()');
assert.equal(firstLabel(),'0 % busy','a wholly empty viewport is 0%');
read('togglePin()');
assert.equal(firstLabel(),'0 % busy','unpin also updates the visible window');
read('togglePin()');
ids.h6.onclick();
assert.equal(sc.scrollLeft,0);assert.equal(read('timeZoom'),1);assert.equal(read('end-start'),6*H);
assert.equal(sc.scrollWidth,sc.clientWidth);
read('pinchGesture={frame:null};range(D.end-6*HOUR,D.end,true)');
assert.equal(read('pinchGesture'),null,'a preset cancels stale pinch preview');
ui.later={...ui.fixture,end:now+600000,observedThrough:now+600000};
read('pendingData=prepareData(later);pendingFeedSource="fast";applyPending()');
assert.equal(read('end'),ui.later.end);
assert.equal(read('end-start'),6*H,'latest six-hour selection retains its span when fresh data arrives');
mobile=false;sc.clientWidth=1000;read('moveRangeControls();render()');
assert.equal(ids.rangePresets.nextElementSibling,ids.periodRange,'desktop controls return to their original position');
assert.equal(sc.scrollWidth,sc.clientWidth,'desktop fit remains intact');
assert.equal(read('timeZoom'),1);
console.log('Timeline UI fixtures passed (mobile/desktop fit, viewport labels, pan, unknown, pinned copies, range controls, latest 6h refresh).');

// Version-less historical feed's lane 7 is the gate, including unknown
// intervals. The extended feed has a distinct real bench 7 and synthetic 8.
ui.oldSeven={...ui.fixture,unknown:[{bench:7,start:origin+H,end:origin+2*H}],
  runs:[...ui.fixture.runs,{id:'E08',key:'E08',role:'gate',pipeline:'P01',takenAt:origin+2*H,runningAt:origin+2*H,end:origin+3*H,result:'passed'}]};
assert.equal(read('validateFeed(oldSeven).unknownByBench[8].length'),1);
assert.equal(read('validateFeed(oldSeven).unknownByBench[7].length'),0);
ui.newSeven={...ui.oldSeven,bench7Since:origin+2*H,
  unknown:[{bench:7,start:origin,end:origin+2*H},{bench:8,start:origin+H,end:origin+2*H}],
  runs:[...ui.oldSeven.runs,{id:'E07',key:'E07',role:'fix',bench:7,pipeline:'P01',takenAt:origin+2*H,runningAt:origin+2*H,end:origin+3*H,result:'done'}]};
assert.equal(read('validateFeed(newSeven).runsByBench[7][0].role'),'fix');
assert.equal(read('validateFeed(newSeven).runsByBench[8][0].role'),'gate');
assert.throws(()=>read('validateFeed({...newSeven,bench7Since:undefined})'));
assert.throws(()=>read('validateFeed({...newSeven,unknown:[]})'));
assert.throws(()=>read('validateFeed({...newSeven,unknown:[...newSeven.unknown,{bench:9,start:newSeven.start,end:newSeven.end}]})'));
mobile=true;sc.clientWidth=320;
read('D=prepareData(oldSeven);range(D.start,D.end);render()');
assert.equal(read('layout.lanes.join(",")'),'11,12,13,14,15,16,6,8');
read('D=prepareData(newSeven);range(D.start,D.end);render()');
assert.equal(read('layout.lanes.join(",")'),'11,12,13,14,15,16,6,8');
assert.equal(read('visibleLabels.find(([i])=>i===13)[1].textContent'),'≤ 13 %');
assert.equal(read('visibleLabels.find(([i])=>i===8)[1].textContent'),'13 % busy');
assert.equal(sc.scrollWidth,sc.clientWidth);
ids.gate.checked=false;read('render()');
assert.equal(read('layout.lanes.join(",")'),'11,12,13,14,15,16,6');
assert.equal(read('visibleLabels.filter(([i])=>i===6).length'),2);
assert.equal(read('visibleLabels.filter(([i])=>i===8).length'),0);
console.log('Extended feed, legacy coverage, mobile labels and gate toggle fixtures passed.');

// Places and real working times. The second run has a place only, the third neither.
const M=60000,task=(key,from,to,more={})=>({id:key,key,role:'write',bench:1,pipeline:'P01',takenAt:origin+from*M,end:origin+to*M,result:'done',...more});
ui.exact={...ui.fixture,unknown:[1,2,3,4,5,6].map(bench=>({bench,start:origin+20*M,end:origin+40*M})),runs:[
  task('E01',0,60,{place:3,began:origin+10*M,ended:origin+50*M}),
  task('E02',60,120,{place:1}),
  task('E03',60,120),
]};
read('D=validateFeed(exact);D=prepareData(exact);range(D.start,D.start+2*HOUR)');
assert.deepEqual(JSON.parse(read('JSON.stringify(exact.runs.map(slot))')),[13,11,12],'a place is a row; a run without one takes a free row');
assert.deepEqual(JSON.parse(read('JSON.stringify(partsFor(exact.runs[0]).map(([a,b,k])=>[(b-a)/60000,k]))')),[[10,'w'],[40,'a'],[10,'d']]);
assert.deepEqual(JSON.parse(read('JSON.stringify(partsFor(exact.runs[1]).map(([a,b,k])=>[(b-a)/60000,k]))')),[[60,'a']]);
assert.deepEqual(JSON.parse(read('JSON.stringify(metrics(13))')),{a:40*M,x:0,w:20*M,o:0,u:0,e:60*M,tasks:{write:40*M}},'given times stand where the journal is silent');
assert.equal(read('agentTotals().tasks.write'),160*M);
assert.equal(read('agentTotals().x'),120*M,'runs without real times are counted apart');
assert.deepEqual(JSON.parse(read('JSON.stringify(exact.runs.map(r=>fillOf(r,"a")))')),['#52d6a5','url(#untimed-write)','url(#untimed-write)']);
assert.deepEqual(JSON.parse(read('JSON.stringify([13,11].map(i=>visibleLabels.find(([k])=>k===i)[1].textContent))')),['33 % busy','≤ 50 %'],'only a row without real times shows a maximum');
read("selectRun(exact.runs[0],'d',exact.runs[0].ended,exact.runs[0].end)");
assert.match(ids.detailBody.children[0].textContent,/not handed in yet/);
for(const bad of ["{place:7}","{place:0}","{began:exact.start+1}","{began:exact.runs[0].end,ended:exact.runs[0].end}","{began:exact.start,ended:exact.runs[0].end+1}"])
  assert.throws(()=>read('validateFeed({...exact,runs:[{...exact.runs[0],began:undefined,ended:undefined,...'+bad+'}]})'),bad);
read('selectPipeline("")');
console.log('Places and real working times passed (rows, pieces, totals, journal gaps, schema).');

// Coordinator observations narrow the upper bound without becoming exact work.
ui.observedLifecycle={...ui.exact,unknown:[],runs:[
  task('E01',0,60,{place:1,runningAt:origin+20*M,observedStart:origin+10*M,observedEnd:origin+50*M}),
]};
read('D=validateFeed(observedLifecycle);D=prepareData(observedLifecycle);range(D.start,D.start+HOUR)');
assert.deepEqual(JSON.parse(read('JSON.stringify(partsFor(D.runs[0]).map(([a,b,k])=>[(b-a)/60000,k]))')),[[10,'w'],[40,'a'],[10,'d']]);
assert.equal(read('isExact(D.runs[0])'),false);
assert.equal(read('metrics(11).a'),40*M);
assert.equal(read('metrics(11).x'),40*M,'observed lifecycle is still an upper bound on actual work');
assert.equal(read('fillOf(D.runs[0],"a")'),'url(#observed-write)');
assert.match(read('pieceLabel(D.runs[0],"a")'),/Observed lifecycle/);
read("selectRun(D.runs[0],'a',D.runs[0].observedStart,D.runs[0].observedEnd)");
assert.match(ids.detailBody.children[0].textContent,/Observed lifecycle/);
ui.bothSources={...ui.observedLifecycle,runs:[{...ui.observedLifecycle.runs[0],began:origin+12*M,ended:origin+45*M}]};
read('D=validateFeed(bothSources);D=prepareData(bothSources);range(D.start,D.start+HOUR)');
assert.equal(read('fillOf(D.runs[0],"a")'),'#52d6a5');
assert.equal(read('metrics(11).x'),0);
assert.equal(read('metrics(11).a'),33*M,'exact work takes precedence over observed lifecycle');
for(const bad of ["{observedEnd:undefined}","{runningAt:undefined}","{observedStart:origin+21*M}","{observedEnd:origin+61*M}"]){
  // The VM has no origin binding; read the fixture start instead.
  const malformed=bad.replaceAll("origin","observedLifecycle.start").replaceAll("M","60000");
  assert.throws(()=>read('validateFeed({...observedLifecycle,runs:[{...observedLifecycle.runs[0],...'+malformed+'}]})'),bad);
}
read('selectPipeline("")');
console.log('Observed lifecycle has distinct provenance and upper-bound rendering.');

// A real-shaped feed: shared gate, failed retry, exact merged edge and a
// green requalification. Legacy unknown membership must never show zero.
const gateRun=(key,at,result,pipeline,relatedPipelines)=>({id:key,key,role:'gate',pipeline,
  takenAt:now+at-1000,runningAt:now+at-1000,end:now+at,result,
  ...(relatedPipelines?{relatedPipelines}:{}),...(result==='in_progress'?{open:true}:{})});
ui.gateFixture={...ui.fixture,end:now+60000,observedThrough:now+60000,
  pipelines:[
    {alias:'P01',pr:42,prUrl:'https://github.com/frguthmann/Agentic_WebGPU/pull/42'},
    {alias:'P02',pr:43,prUrl:'https://github.com/frguthmann/Agentic_WebGPU/pull/43'},
    {alias:'P03'},
  ],
  runs:[
    gateRun('E01',-7200000,'passed','P01'),
    gateRun('E02',-5000,'passed','P01',['P02']),
    gateRun('E03',-4000,'failed','P02'),
    gateRun('E04',-3000,'passed','P02'),
    gateRun('E05',-2000,'passed','P03'),
    gateRun('E06',-1000,'ended','P02'),
    gateRun('E07',60000,'in_progress','P02'),
    {id:'E08',key:'E08',role:'merge',bench:6,pipeline:'P02',takenAt:now-4000,runningAt:now-4000,end:now-3900,result:'merged'},
  ],
  edges:[{from:'E02',to:'E08',kind:'passed_to_merge'}],unknown:[],
};
const gateRows=JSON.parse(read('JSON.stringify(gateQualifications(gateFixture,gateFixture.end-3600000,gateFixture.end))'));
assert.deepEqual(gateRows.map(r=>r.count),[2,0,1,null,null,null]);
assert.deepEqual(gateRows[0].repeated,[42],'repeat uses evidence before the selected period');
assert.deepEqual(gateRows[0].merged,[43],'merge requires an exact observed edge');
assert.deepEqual(gateRows[2].merged,[],'a repeated pass does not inherit merges');
read('D=validateFeed(gateFixture);range(D.end-HOUR,D.end,true)');
assert.equal(ids.gateChart.children.length,6);
assert.match(ids.gateSummary.textContent,/3 PR qualifications \(2 distinct PRs\).*1\.50 PRs/);
ids.gateChart.children[0].onclick();
assert.equal(ids.gateChart.children[0].attributes['aria-pressed'],'true');
assert.match(ids.gateInfo.children[0].textContent,/2 PRs qualified/);
assert.match(ids.gateInfo.children[1].textContent,/#43/);
assert.equal(ids.gateInfo.children[2].children[0].href,'https://github.com/frguthmann/Agentic_WebGPU/pull/42');
const firstButton=ids.gateChart.children[0];
ids.zin.onclick();
assert.equal(ids.gateChart.children[0],firstButton,'zoom does not rebuild or narrow gate chart');
read('range(D.start,D.end)');
assert.equal(ids.gateChart.children.length,7);
console.log('Gate chart fixtures passed (grouping, retries, distinct PRs, validated merge links, unknown/open, range, click and zoom preservation).');
ui.corroborated={...ui.gateFixture,runs:ui.gateFixture.runs.map(r=>r.role==='merge'?{...r,result:'ended'}:r)};
ui.gateDetails={generatedAt:new Date(ui.gateFixture.end).toISOString(),
  pipelines:[{pr:43,state:'merged',end:now-4000}]};
assert.equal(read('gateQualifications(corroborated,corroborated.start,corroborated.end,gateDetails)[1].merged[0]'),43);
assert.equal(read('gateQualifications(corroborated,corroborated.start,corroborated.end)[1].merged.length'),0);
assert.equal(read('gateQualifications(corroborated,corroborated.start,corroborated.end,{...gateDetails,generatedAt:null})[1].merged.length'),0);
assert.equal(read('gateQualifications(corroborated,corroborated.start,corroborated.end,{...gateDetails,pipelines:[{...gateDetails.pipelines[0],end:corroborated.end}]})[1].merged.length'),0);
console.log('Merge corroboration fixtures passed (same generation, exact edge and timestamp in run).');

// Load is a time-aligned step trace of candidate PRs in actual gate execution,
// including failed or in-progress gates, not an outcome/merge total.
ui.loadFixture={pipelines:[{alias:'a',pr:11},{alias:'b',pr:12},{alias:'c',pr:13},{alias:'x'}],runs:[
 {role:'gate',pipeline:'a',relatedPipelines:['b'],takenAt:1,runningAt:2,end:6,result:'failed'},
 {role:'gate',pipeline:'b',relatedPipelines:['c'],takenAt:3,runningAt:4,end:8,result:'passed'},
 {role:'gate',pipeline:'x',takenAt:8,runningAt:8,end:9,result:'passed'},
 {role:'gate',pipeline:'a',takenAt:9,end:10,result:'in_progress'},
]};
assert.deepEqual(JSON.parse(read('JSON.stringify(gateLoad(loadFixture,0,10,[{start:5,end:6}]))')),
 [{start:0,end:2,count:0},{start:2,end:4,count:2},{start:4,end:5,count:3},
  {start:5,end:6,count:null},{start:6,end:8,count:2},{start:8,end:9,count:null},{start:9,end:10,count:0}]);
assert.deepEqual(JSON.parse(read('JSON.stringify(gateLoad(loadFixture,3,7,[]))')),
 [{start:3,end:4,count:2},{start:4,end:6,count:3},{start:6,end:7,count:2}]);
// The real renderer has the chart path and pinned label at the bottom of the
// existing scrollable SVG (not a second scrollport).
ids.gate.checked=true;read('D=validateFeed(gateFixture);range(D.start,D.end)');
const loadPath=()=>read('Array.from(svg.children).find(n=>svgGeometry.get(n)?.attrs?.["data-gate-load"]==="")');
assert.ok(loadPath().attributes.d.includes('M'));
assert.equal(ids.gateLoadNote.hidden,false);
assert.ok(ids.laneOverlay.children.some(n=>n.textContent==='PRs in gate'));
const pathBefore=loadPath().attributes.d;
read('const pinchTest={base:{...layout},geometry:Array.from(svg.children,n=>({n,...svgGeometry.get(n)}))};previewPinch(2,pinchTest)');
assert.notEqual(loadPath().attributes.d,pathBefore,'pinch moves the step trace with the same time-axis coordinates');
read('render()');
const pathAtZoom=loadPath().attributes.d;
read('sc.scrollLeft=scrollMax();updateScrollControl()');
assert.equal(loadPath().attributes.d,pathAtZoom,'pan scrolls the shared SVG without recalculating the step trace');
ids.gate.checked=false;read('render()');
assert.equal(loadPath(),undefined);assert.equal(ids.gateLoadNote.hidden,true);
console.log('Gate load fixtures passed (grouped/overlapping membership, failures, waiting, gaps, boundaries, pinned label, pinch and pan, visibility).');

// One row for each agent that the loop can run at once: a run takes the first free row, whatever its task or its bench.
ui.crew={...ui.fixture,unknown:[1,2,3,4,5,6].map(bench=>({bench,start:origin+5*H,end:origin+6*H})),runs:[['write',1,0,4],['write',1,1,3],['fix',1,1,3],['spec',4,2,4],['rule',5,2,6],['planner',3,4,5],['merge',6,4,5]].map(([role,bench,a,b],i)=>({id:'E1'+i,key:'E1'+i,bench,role,pipeline:'P01',takenAt:origin+a*H,runningAt:origin+(a+.5)*H,end:origin+b*H,result:'done'}))};
runInNewContext('D=prepareData(crew);start=D.start;end=D.end',ui);
const plain=code=>JSON.parse(JSON.stringify(read(code)));
assert.deepEqual(plain('[...D.rowOf]'),[['E10',11],['E11',12],['E12',13],['E13',14],['E14',15],['E15',11],['E16',6]]);
assert.deepEqual(plain('metrics(11)'),{a:5*H,x:5*H,w:0,o:0,u:H,e:2*H,tasks:{write:4*H,planner:H}});
assert.deepEqual(plain('benchMetrics(1)'),{a:4*H,x:4*H,w:0,o:0,u:H,e:3*H,tasks:{write:3*H,fix:H}},'a bench that two agents share counts once');
assert.deepEqual(plain('agentTotals()'),{tasks:{write:6*H,fix:2*H,review:5*H,planner:H},a:14*H,x:14*H,w:0,o:0,e:28*H,u:6*H,known:42*H},'Git needs no agent');
assert.equal(read('Math.max(...[...D.tracks.values()].map(t=>t.of))'),1);
assert.equal(new Set(plain('["write","fix","spec","planner","gate"].map(role=>colorOf({role}))')).size,5);
assert.equal(read('colorOf({role:"spec"})===colorOf({role:"rule"})'),true);
// Where the insights explain the free benches, a free agent is not unknown, but an agent at work still is.
read('setInsights({...NO_INSIGHTS,version:2,to:D.end,empty:[1,2,3,4].map(bench=>({bench,from:D.start+5*HOUR,to:D.start+6*HOUR,cause:"files"}))})');
assert.deepEqual(plain('(p=>[p.unknownByRow[11].length,p.unknownByRow[15].length])(prepareData(crew))'),[0,1]);
assert.match(read('freeText(12,D.start+4*HOUR)'),/^Agent 2 · free 2 h 00 min\n.*\nCause at [0-9:]+: no task for this agent$/);
read('INSIGHTS.empty.push({bench:7,from:D.start+3*HOUR,to:D.start+5*HOUR,cause:"files",by:["#5"]})');
assert.match(read('freeText(12,D.start+4*HOUR)'),/Cause at [0-9:]+: Files held by another PR \(#5\)$/);
read('setInsights(null)');
// More agents than rows: the last ones share a row.
ui.crowded={...ui.crew,runs:[0,1,2,3,4,5,6].map(i=>({...ui.crew.runs[3],id:'E2'+i,key:'E2'+i}))};
assert.equal(read('Math.max(...[...prepareData(crowded).tracks.values()].map(t=>t.of))'),2);
console.log('One row for each agent, one color for each task: fixtures passed.');

// A reservation written after the drain cutoff may disappear without a running
// report. The next reservation can start before that disappearance is observed.
const at=m=>origin+m*M;
const offered=(role,bench,place,minute,extra={})=>({role,bench,place,takenAt:at(minute),...extra});
const offers=project([
 {at:at(0),subject:'seed',state:{runs:{}}},
 {at:at(1),subject:'take writer',state:{runs:{writer:offered('write',1,1,1,{ticket:'T-0483'})}}},
 {at:at(3),subject:'withdraw writer',state:{runs:{planner:offered('planner',3,1,2.95)}}},
 {at:at(4),subject:'withdraw planner',state:{runs:{}}},
 {at:at(5),subject:'take writer',state:{runs:{writer:offered('write',1,1,5,{ticket:'T-0285'})}}},
 {at:at(6),subject:'running writer',state:{runs:{writer:offered('write',1,1,5,{ticket:'T-0285',runningAt:at(6)})}}},
 {at:at(7),subject:'writer done',state:{runs:{}}},
 {at:at(8),subject:'take planner',state:{runs:{planner:offered('planner',3,1,8)}}},
 {at:at(9),subject:'machine',state:{runs:{planner:offered('planner',3,1,8)}}},
],at(10),10*M);
ui.offers=offers;
read('D=validateFeed(offers);D=prepareData(offers);start=D.start;end=D.end;render()');
assert.deepEqual(plain('D.runs.map(r=>partsFor(r).map(p=>p[2]))'),[['o'],['o'],['a'],['p']]);
assert.deepEqual(plain('metrics(11)'),{a:2*M,x:2*M,w:4*M,o:4*M,u:M,e:3*M,tasks:{write:2*M}},'overlapping reservation observations count once as waiting, not work');
const blocks=ids.timeline.children.filter(n=>n.attributes['data-run']);
assert.equal(blocks.filter(n=>n.attributes['data-state']==='a').length,1,'only confirmed run draws a work bar');
assert.equal(blocks.filter(n=>['o','p'].includes(n.attributes['data-state'])).length,3);
assert.ok(blocks.filter(n=>['o','p'].includes(n.attributes['data-state'])).every(n=>n.attributes.fill==='#91a3b4'));
assert.match(blocks.find(n=>n.attributes['data-state']==='o').attributes['aria-label'],/ended without a confirmed start/);
assert.match(blocks.find(n=>n.attributes['data-state']==='p').attributes['aria-label'],/awaiting confirmation/);

// Exact work outweighs an overlapping estimated run, and multiple estimated
// runs of the same or different tasks may not inflate the task breakdown.
ui.overlap={...ui.offers,unknown:[],runs:[
 task('E01',0,8,{place:1,role:'write',runningAt:at(1)}),
 task('E02',1,5,{place:1,role:'fix',runningAt:at(2)}),
 task('E03',2,4,{place:1,role:'fix',runningAt:at(2)}),
 task('E04',2,6,{place:1,role:'planner',bench:3,began:at(3),ended:at(5)}),
 task('E05',6,10,{place:1,result:'ended'}),
]};
read('D=prepareData(overlap);start=D.start;end=D.end;render()');
assert.deepEqual(plain('metrics(11)'),{a:8*M,x:6*M,w:2*M,o:2*M,u:0,e:0,tasks:{write:5*M,fix:M,planner:2*M}});
assert.equal(read('Object.values(agentTotals().tasks).reduce((a,b)=>a+b,0)'),8*M);
assert.equal(read('partsFor({...D.runs[0],runningAt:undefined}).every(isWork)'),true,'explicit legacy completion is work evidence even without runningAt');
console.log('Unconfirmed reservations and overlap fixtures passed (exporter, pending/ended, cutoff, visual blocks, exact work precedence, task totals).');

// A gap describes missing journal observations, not missing actual work.
 // A completed gate with a confirmed start and outcome, and a coordinator-
 // observed lifecycle, retain their evidence. The open/unconfirmed and stale
 // suffix remain unknown; daily qualification counts exactly zero PRs.
 const dt=now-60*M;
 ui.confirmedGap={...ui.offers,start:dt,end:dt+20*M,observedThrough:dt+16*M,
  unknown:[1,2,3,4,5,6,7].map(bench=>({bench,start:dt+M,end:dt+20*M})),
  runs:[{id:'gate-gap',key:'gate-gap',role:'gate',pipeline:ui.offers.pipelines[0].alias,takenAt:dt,runningAt:dt+M,end:dt+16*M,result:'passed'}]};
 read('D=prepareData(confirmedGap);start=D.start;end=D.end');
 assert.equal(read('metrics(8).a'),15*M,'the recorded gate occupies the silent interval');
 assert.equal(read('metrics(8).u'),4*M,'the later unobserved suffix stays unknown');
 const baseGate={role:'gate',daily:true,members:[],token:'private-token',tip:'private-main',tree:'private-tree',takenAt:dt,runningAt:dt+M};
 const dailyRun=project([
  {at:dt,subject:'take gate-daily',state:{runs:{'gate-daily':{...baseGate,runningAt:undefined}}}},
  {at:dt+M,subject:'running gate-daily',state:{runs:{'gate-daily':baseGate}}},
  {at:dt+16*M,subject:'gate-daily received pass on private-main',state:{runs:{},daily:{lastAttempt:{token:baseGate.token,sha:baseGate.tip,tree:baseGate.tree,result:'pass',at:dt+16*M}}}},
 ],dt+20*M,20*M);
 ui.dailyRun=dailyRun;
 assert.equal(dailyRun.runs[0].result,'passed');
 assert.equal(dailyRun.runs[0].daily,true);
 assert.equal(dailyRun.unknown.find(u=>u.bench===7).start,dt+M,'raw silence retained for diagnosis');
 ids.gate.checked=true;
 read('setInsights(null);D=validateFeed(dailyRun);range(D.start,D.end,true)');
 assert.deepEqual(plain('metrics(8)'),{a:15*M,x:0,w:M,o:0,u:4*M,e:0,tasks:{machine:15*M}});
 assert.deepEqual(plain('gateLoad(D,start,end,unknownFor(8))'),[{start:dt,end:dt+16*M,count:0},{start:dt+16*M,end:dt+20*M,count:null}]);
 assert.equal(read('gateQualifications(D,start,end)[0].count'),0);
 assert.equal(read('gateQualifications(D,start,end)[0].daily'),true);
 assert.match(ids.gateSummary.textContent,/1 daily main pass/);
 ids.gateChart.children[0].onclick();
 assert.match(ids.gateInfo.children[0].textContent,/Daily main qualification.*Passed/);
 assert.equal(read('visibleLabels.find(([i])=>i===8)[1].textContent'),'75 % busy');
 assert.ok(ids.timeline.children.some(n=>n.attributes['data-run']===dailyRun.runs[0].key&&n.attributes['data-state']==='a'));
 assert.throws(()=>read('validateFeed({...dailyRun,runs:[{...dailyRun.runs[0],daily:false}]})'));
 assert.throws(()=>read('validateFeed({...dailyRun,pipelines:[{...dailyRun.pipelines[0],pr:42,prUrl:prURL(42)}]})'));
 // An ordinary gate with an exact result retains its proved coverage too;
 // a generic ended reservation or an open gate does not erase any gaps.
 const nonDaily={...dailyRun.runs[0],daily:undefined};
 ui.gapVariants={...dailyRun,runs:[{...nonDaily,result:'ended'}]};
 assert.equal(read('(p=>p.unknownByRow[8][0].start)(prepareData(gapVariants))'),dt+M);
 ui.gapVariants.runs=[{...nonDaily,result:'in_progress',open:true}];
 assert.equal(read('(p=>p.unknownByRow[8][0].start)(prepareData(gapVariants))'),dt+M);
 ui.gapVariants.runs=[nonDaily];
 assert.equal(read('(p=>p.unknownByRow[8][0].start)(prepareData(gapVariants))'),dt+16*M);
 // Evidence of one agent cannot establish the surrounding agents' activity.
 const witness={...ui.offers,unknown:[1,2,3,4,5,6,7].map(bench=>({bench,start:at(1),end:at(9)})),
  observedThrough:at(10),runs:[{...task('E-witness',0,10,{place:1,runningAt:at(3)}),observedStart:at(2),observedEnd:at(8)}]};
 ui.witness=witness;
 read('D=prepareData(witness);start=D.start;end=D.end');
 assert.deepEqual(plain('partsFor(D.runs[0]).map(([a,b,k])=>[(b-a)/60000,k])'),[[1,'w'],[6,'a'],[1,'d']]);
 assert.equal(read('metrics(11).x'),6*M,'observed work remains an upper bound');
 assert.equal(read('benchMetrics(1).a'),6*M,'bench totals retain evidence too');
 assert.equal(read('metrics(12).u'),8*M,'another agent remains unknown');
 ui.witness.runs=[{...task('E-witness',0,10,{place:1,runningAt:at(3)}),began:at(2),ended:at(8)}];
 read('D=prepareData(witness);start=D.start;end=D.end');
 assert.equal(read('metrics(11).a'),6*M);
 assert.equal(read('benchMetrics(1).u'),2*M,'exact work proves a shared bench active only during work, not while one agent waits');
 assert.equal(read('metrics(12).u'),8*M);
 console.log('Confirmed gate / daily load / observed lifecycle coverage fixtures passed.');

assert.equal(read('gateKindLabels({gateKind:"targeted"})'),'Targeted gate');
assert.equal(read('gateKindLabels({gateKind:"full"})'),'Full gate');
assert.equal(read('gateKindLabels({gateKind:"shadow"})'),'Shadow gate (full + targeted)');
assert.equal(read('gateKindLabels({gateKind:"plan"})'),'Plan gate');
assert.equal(read('gateKindLabels({})'),'Gate (type unknown)');
assert.equal(read('(()=>{const old=lang;lang="fr";const x=gateKindLabels({gateKind:"targeted"});lang=old;return x})()'),'Gate partiel');
ui.kindFeed={...ui.gateFixture,runs:ui.gateFixture.runs.map(r=>r.role==='gate'?{...r,gateKind:'targeted'}:r)};
assert.equal(read('validateFeed(kindFeed).runs[0].gateKind'),'targeted');
assert.throws(()=>read('validateFeed({...kindFeed,runs:kindFeed.runs.map(r=>({...r,gateKind:"secret"}))})'));

// Handoffs connect the colored work pieces, not the thin pre/post-work waits.
// A second run overlapping the review makes its work rectangle a subtrack.
ui.arrowFeed={...ui.fixture,end:origin+20*M,observedThrough:origin+20*M,unknown:[],
 pipelines:[{alias:'P01',pr:1134,prUrl:'https://github.com/frguthmann/Agentic_WebGPU/pull/1134'},{alias:'P02',pr:1135,prUrl:'https://github.com/frguthmann/Agentic_WebGPU/pull/1135'}],
 runs:[
  task('E01',0,5,{role:'fix',place:3,began:origin+M,ended:origin+3*M}),
  task('E02',5,11,{role:'spec',bench:4,place:4,runningAt:origin+8*M,observedStart:origin+7*M,observedEnd:origin+9*M}),
  task('E03',11,15,{role:'gate',bench:undefined,runningAt:origin+13*M,result:'passed'}),
  task('E04',15,17,{role:'fix',place:5,result:'ended'}),
  task('E05',17,18,{role:'merge',bench:6,result:'merged'}),
  task('E06',4,12,{pipeline:'P02',place:4,began:origin+6*M,ended:origin+10*M}),
  task('E07',12,16,{pipeline:'P02',role:'spec',bench:4,place:6,began:origin+13*M,ended:origin+15*M}),
 ],
 edges:[
  {from:'E01',to:'E02',kind:'publish_to_review'},
  {from:'E02',to:'E03',kind:'review_to_gate'},
  {from:'E03',to:'E04',kind:'handoff'},
  {from:'E04',to:'E05',kind:'handoff'},
  {from:'E06',to:'E07',kind:'publish_to_review'},
 ]};
mobile=true;sc.clientWidth=320;ids.dep.checked=true;ids.gate.checked=true;read('setInsights(null);D=validateFeed(arrowFeed);selectPipeline("");range(D.start,D.end)');
const arrowPaths=()=>ids.timeline.children.filter(n=>/^arrow(?: |$)/.test(n.attributes.class||''));
const workRect=key=>ids.timeline.children.find(n=>n.attributes['data-run']===key&&n.attributes['data-state']==='a').attributes;
const pathEndpoints=n=>{const nums=n.attributes.d.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number);return [nums[0],nums[1],...nums.slice(-2)]};
const workEndpoints=(a,b)=>{const s=workRect(a),t=workRect(b);return [+s.x + +s.width,+s.y + +s.height,+t.x,+t.y]};
const assertEndpoints=(arrow,a,b)=>{
 const expected=workEndpoints(a,b),actual=pathEndpoints(arrow);
 for(let i=0;i<4;i++)assert.ok(Math.abs(actual[i]-expected[i])<1e-8,'arrow endpoint '+i+' touches colored work: '+actual+' vs '+expected);
};
assertEndpoints(arrowPaths()[0],'E01','E02');
assertEndpoints(arrowPaths()[1],'E02','E03');
assert.equal(arrowPaths().length,3,'no graphic handoff attaches to an offer with no work block');
assertEndpoints(arrowPaths()[2],'E06','E07');
assert.equal(read('allEdges().length'),5,'source relationships remain available for details');
ids.dep.checked=false;read('render()');
assert.equal(arrowPaths().length,0,'all arrows toggle still works');
read('selectPipeline("P01");zoomTo(4,layout.L)');
assert.equal(arrowPaths().length,2,'highlighted pipeline retains its handoffs while zooming');
assertEndpoints(arrowPaths()[0],'E01','E02');
assertEndpoints(arrowPaths()[1],'E02','E03');
const selectedArrowHit=ids.timeline.children.find(n=>n.attributes.class==='arrow-hit');
assert.equal(selectedArrowHit.attributes.d,arrowPaths()[0].attributes.d,'accessible hit path follows the visible arrow');
read('range(D.start+5*60000,D.start+20*60000)');
assert.equal(arrowPaths().length,1,'post-work waiting alone in range is not an anchor');
read('range(D.start,D.start+6*60000)');
assert.equal(arrowPaths().length,0,'pre-work waiting alone in range is not an anchor');
read('range(D.start,D.end);setInsights({...NO_INSIGHTS,waits:[{key:"W01",kind:"approval",pipeline:"P01",pr:1134,from:D.start+4*60000,to:D.start+5*60000}],edges:[{wait:"W01",to:"E02",kind:"approval_to_run"}]});render()');
const ownerArrow=arrowPaths().at(-1),ownerEnd=pathEndpoints(ownerArrow);
assert.equal(arrowPaths().length,3,'an explicit owner answer remains a causal source');
assert.equal(ownerEnd[0],read('timeX(D.start+5*60000)'));
assert.equal(ownerEnd[2],+workRect('E02').x,'owner handoff still reaches review work, not waiting');
ids.gate.checked=false;read('render()');
assert.equal(arrowPaths().length,2,'hidden gate has no dependency arrow');
ids.gate.checked=true;ids.dep.checked=true;read('setInsights(null);selectPipeline("")');
// A confirmed legacy run may contain a journal gap. Do not anchor to an
// invisible part of its upper-bound work or to a fully hidden reservation.
ui.arrowGap={...ui.arrowFeed,runs:ui.arrowFeed.runs.map(r=>r.key==='E06'?{...r,place:2,began:undefined,ended:undefined,runningAt:origin+6*M}:r),
 unknown:[1,2,3,4,5].map(bench=>({bench,start:origin+10*M,end:origin+12*M}))};
read('D=validateFeed(arrowGap);selectPipeline("P02");range(D.start,D.end)');
assertEndpoints(arrowPaths().at(-1),'E06','E07');
ui.arrowGap.unknown=ui.arrowGap.unknown.map(u=>({...u,start:origin+4*M}));
read('D=validateFeed(arrowGap);selectPipeline("P02");render()');
assert.ok(!workRectOrNull('E06'));
assert.equal(arrowPaths().length,2,'fully unknown source has no work anchor');
function workRectOrNull(key){return ids.timeline.children.find(n=>n.attributes['data-run']===key&&n.attributes['data-state']==='a')}
console.log('Dependency arrow fixtures passed (exact/observed/gate work, overlapping tracks, no offers, clipped gaps, zoom, highlighting and owner answers).');
