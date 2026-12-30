import { strict as assert } from 'node:assert';
import { project, validate } from './timeline.mjs';
const ms=1_798_000_000_000;
const t=n=>ms+n*1000;
const run=(role,sec,bench,extras={})=>({role,takenAt:t(sec),bench,pr:42,head:'private-head',tree:'private-tree',secret:'must-not-publish',...extras});
const snap=(sec,subject,runs)=>({at:t(sec),subject,state:{runs,private:'must-not-publish'}});
const data=project([
  snap(0,'seed',{}),
  snap(1,'take spec-private',{a:run('spec',1,4)}),
  snap(2,'running spec-private',{a:run('spec',1,4,{runningAt:t(2)})}),
  snap(4,'a pass',{}),
  snap(5,'take rule-private',{b:run('rule',5,5)}),
  snap(6,'running rule-private',{b:run('rule',5,5,{runningAt:t(6)})}),
  snap(7,'b pass',{}),
  snap(8,'take gate-private',{c:run('gate',8,undefined)}),
  snap(9,'running gate-private',{c:run('gate',8,undefined,{runningAt:t(9)})}),
  snap(12,'c pass (1 PRs)',{}),
  snap(13,'take merge-private',{d:run('merge',13,6)}),
  snap(14,'d merged',{}),
  snap(15,'take write-private',{e:run('write',15,1,{pr:undefined,ticket:'T-1234'})}),
  snap(16,'running write-private',{e:run('write',15,1,{pr:undefined,ticket:'T-1234',runningAt:t(16)})}),
  snap(17,'machine',{e:run('write',15,1,{pr:undefined,ticket:'T-1234',runningAt:t(16)})}),
],t(18),18_000);
assert.equal(data.runs.length,5);
assert.equal(data.edges.length,3);
assert.equal(data.runs.at(-1).open,true);
assert.equal(data.runs.at(-1).end,t(17));
assert.equal(data.unknown.length,7);
assert.equal(data.observedThrough,t(17));
assert.ok(data.unknown.every(x=>x.start===t(17)&&x.end===t(18)));
const json=JSON.stringify(data);
for(const value of ['private-head','private-tree','must-not-publish','spec-private'])assert.ok(!json.includes(value));
assert.ok(data.pipelines.some(p=>p.prUrl==='https://github.com/frguthmann/Agentic_WebGPU/pull/42'));
assert.ok(data.pipelines.some(p=>p.ticket==='T-1234'));
assert.throws(()=>validate({...data,leak:'private'}));
assert.throws(()=>validate({...data,pipelines:[{alias:'P1234567890abcdef',pr:42,prUrl:'https://example.org'}]}));
const changed=project([
  snap(1,'take a',{a:run('spec',1,4)}),
  snap(2,'a pass',{}),
  snap(3,'take b',{b:run('gate',3,undefined,{head:'different'})}),
],t(4),4_000);
assert.equal(changed.edges.length,0);
assert.equal(data.runs[0].id,changed.runs[0].id);
assert.equal(data.runs[0].pipeline,changed.runs[0].pipeline);
const stale=project([snap(0,'seed',{}),snap(700,'machine',{})],t(701),701_000);
assert.ok(stale.unknown.every(u=>u.start===t(0)&&u.end===t(701)));
const lost=project([snap(1,'take a',{a:run('write',1,1)}),snap(2,'machine',{})],t(2),2000);
assert.equal(lost.runs[0].result,'ended');
assert.equal(lost.runs[0].open,undefined);
const missing=project([snap(1,'take a',{a:run('write',1,undefined)}),snap(2,'machine',{})],t(3),3000);
assert.ok(missing.unknown.every(u=>u.start===t(0)&&u.end===t(3)));
const empty=project([],t(1),1000);
assert.equal(empty.observedThrough,null);assert.equal(empty.unknown.length,7);
// The times an agent gave, and its place. Another launch, a wrong token or no real length says nothing.
const reported=(worked,extras={},observedWork)=>{
  const a=run('write',1,1,{pr:undefined,ticket:'T-1234',token:'secret-token',place:2,...extras});
  const snapshots=[snap(1,'take write-T-1234',{'write-T-1234':a})];
  if(extras.runningAt!==undefined)snapshots.push({at:extras.runningAt,subject:'running write-T-1234',state:{runs:{'write-T-1234':a}}});
  snapshots.push({at:t(200),subject:'write-T-1234 done',state:{runs:{},worked,observedWork}});
  const d=project(snapshots,t(201),201_000);
  assert.ok(!JSON.stringify(d).includes('secret-token'));
  return d.runs[0];
};
const worked={id:'write-T-1234',token:'secret-token',began:t(20),ended:t(150)};
const exact=reported(worked);
assert.deepEqual([exact.place,exact.takenAt,exact.began,exact.ended,exact.end],[2,t(1),t(20),t(150),t(200)]);
const skewed=reported({...worked,began:t(-5),ended:t(230)});
assert.deepEqual([skewed.began,skewed.ended],[t(1),t(200)],'clocks that differ by seconds stay inside the reservation');
for(const wrong of [undefined,{...worked,token:'other'},{...worked,id:'write-T-9999'},{...worked,ended:t(20)},{...worked,began:'soon'}]){
  const r=reported(wrong);assert.equal(r.began,undefined);assert.equal(r.ended,undefined);assert.equal(r.end,t(200));
}
// D-0010: a bounded observed lifecycle is not exact agent work.
const observation={id:'write-T-1234',token:'secret-token',launchedAt:t(12),returnedAt:t(160)};
const observed=reported(undefined,{runningAt:t(30)},observation);
assert.deepEqual([observed.observedStart,observed.observedEnd,observed.began,observed.ended],[t(12),t(160),undefined,undefined]);
const both=reported(worked,{runningAt:t(30)},observation);
assert.deepEqual([both.observedStart,both.observedEnd,both.began,both.ended],[t(12),t(160),t(20),t(150)]);
for(const wrong of [
  {...observation,token:'other'},{...observation,id:'write-T-9999'},
  {...observation,returnedAt:undefined},{...observation,launchedAt:t(31)},
  {...observation,returnedAt:t(300)},{...observation,returnedAt:t(1)},
]){
  const r=reported(undefined,{runningAt:t(30)},wrong);
  assert.equal(r.observedStart,undefined);assert.equal(r.observedEnd,undefined);assert.equal(r.began,undefined);
}
assert.equal(reported(undefined,{},observation).observedStart,undefined,'an unconfirmed launch cannot prove a lifecycle');
// The producer normalizes a same-second Unix timestamp to the millisecond reservation.
const fractionalTaken=t(1)+750;
const fractionalRun=run('write',1,1,{takenAt:fractionalTaken,runningAt:t(4),token:'private'});
const fractionalObservation={id:'writer',token:'private',launchedAt:fractionalTaken,returnedAt:t(8)};
const fractional=project([snap(1,'take writer',{writer:fractionalRun}),snap(4,'running writer',{writer:fractionalRun}),
 {at:t(10),subject:'writer done',state:{runs:{},observedWork:fractionalObservation}}],t(11),11_000).runs[0];
assert.deepEqual([fractional.takenAt,fractional.observedStart,fractional.observedEnd],[fractionalTaken,fractionalTaken,t(8)]);
// If the window begins within the bound, both start and running receipt clamp to its edge.
const beforeWindow=run('write',1,1,{token:'private',runningAt:t(30)});
const clipped=project([snap(1,'take writer',{writer:beforeWindow}),snap(30,'running writer',{writer:beforeWindow}),
 {at:t(200),subject:'writer done',state:{runs:{},observedWork:{...observation,id:'writer',token:'private'}}}],t(201),100_000).runs[0];
assert.deepEqual([clipped.takenAt,clipped.runningAt,clipped.observedStart,clipped.observedEnd],[t(101),t(101),t(101),t(160)]);
assert.equal(clipped.began,undefined);

assert.equal(reported(worked,{place:7}).place,undefined);
assert.equal(project([snap(1,'take gate',{g:run('gate',1,undefined,{place:1})})],t(2),2000).runs[0].place,undefined);
const oneRun=project([snap(1,'take a',{a:run('write',1,1,{place:1})}),snap(100,'a done',{})],t(101),101_000);
for(const bad of [{place:0},{place:7},{began:t(5)},{ended:t(5)},{began:t(9),ended:t(5)},{began:t(0),ended:t(5)},{began:t(5),ended:t(101)},{observedStart:t(5)},{observedStart:t(5),observedEnd:t(9)},{runningAt:t(6),observedStart:t(7),observedEnd:t(9)},{runningAt:t(6),observedStart:t(5),observedEnd:t(101)}])
  assert.throws(()=>validate({...oneRun,runs:[{...oneRun.runs[0],...bad}]}),JSON.stringify(bad));
// Daily main gates have no PR members, and their terminal outcome is stored in
 // the exact private daily attempt. Do not copy token, tip, tree, or note.
 const daily=run('gate',1,undefined,{daily:true,pr:undefined,tip:'private-main',tree:'private-daily-tree',token:'private-daily-token',members:[],runningAt:t(2)});
 const dailyAttempt={token:daily.token,sha:daily.tip,tree:daily.tree,result:'pass',at:t(702),note:'private-daily-note'};
 const dailyFeed=(attempt,extras={})=>project([
   snap(1,'take gate-daily',{'gate-daily':{...daily,...extras,runningAt:undefined}}),
   snap(2,'running gate-daily',{'gate-daily':{...daily,...extras}}),
   {at:t(702),subject:'gate-daily received pass on private-main',state:{runs:{},daily:{lastAttempt:attempt}}},
 ],t(703),703000);
 const dpass=dailyFeed(dailyAttempt);
 assert.equal(dpass.runs[0].daily,true);
 assert.equal(dpass.runs[0].result,'passed');
 assert.equal(dpass.runs[0].runningAt,t(2));
 assert.equal(dpass.runs[0].end,t(702));
 assert.deepEqual(Object.keys(dpass.pipelines[0]),['alias']);
 assert.ok(!JSON.stringify(dpass).includes('private'));
 assert.equal(dailyFeed({...dailyAttempt,result:'fail'}).runs[0].result,'failed');
 for(const bad of [{...dailyAttempt,token:'other'},{...dailyAttempt,sha:'other'},{...dailyAttempt,tree:'other'},{...dailyAttempt,at:t(703)+1},{...dailyAttempt,at:t(1)},{...dailyAttempt,result:'stale'},undefined])
   assert.equal(dailyFeed(bad).runs[0].result,'ended','unproven or non-terminal daily outcome');
 assert.equal(dailyFeed(dailyAttempt,{runningAt:undefined}).runs[0].result,'ended','unconfirmed execution');
 assert.equal(dailyFeed(dailyAttempt,{daily:false}).runs[0].daily,undefined,'ordinary gate is not identified from subject alone');
 assert.throws(()=>validate({...dpass,runs:[{...dpass.runs[0],daily:false}]}));
 assert.throws(()=>validate({...dpass,pipelines:[{...dpass.pipelines[0],pr:42,prUrl:'https://github.com/frguthmann/Agentic_WebGPU/pull/42'}]}));
 assert.throws(()=>validate({...oneRun,runs:[{...oneRun.runs[0],daily:true}]}));
 console.log('Daily gate outcome and privacy fixtures passed.');

console.log('Public timeline fixtures passed.');
// Exercise the real Git reader, including UTF-8 byte lengths and the pre-window seed.
const { mkdtempSync, writeFileSync, rmSync }=await import('node:fs');
const { tmpdir }=await import('node:os');
const { join }=await import('node:path');
const { execFileSync }=await import('node:child_process');
const { journal }=await import('./timeline.mjs');
const dir=mkdtempSync(join(tmpdir(),'timeline-fixture-'));
try {
  const g=(args,env={})=>execFileSync('git',['-C',dir,...args],{env:{...process.env,...env},stdio:'pipe'}).toString().trim();
  g(['init','-q']);
  g(['config','user.email','fixture@example.invalid']); g(['config','user.name','Fixture']);
  const commit=(at,subject,runs)=>{
    writeFileSync(join(dir,'loop-state.json'),JSON.stringify({runs,private:'é漢字'}));
    g(['add','loop-state.json']);
    const when=new Date(at).toISOString();
    g(['commit','-qm',subject],{GIT_AUTHOR_DATE:when,GIT_COMMITTER_DATE:when});
  };
  commit(t(0),'seed',{});
  commit(t(1),'take a',{a:run('spec',1,4)});
  commit(t(2),'a pass',{});
  g(['update-ref','refs/remotes/origin/agent-loop',g(['rev-parse','HEAD'])]);
  const rows=journal(dir,t(3));
  assert.equal(rows.length,3); assert.equal(rows[1].state.private,'é漢字');
  const actual=project(rows,t(3),3000);
  assert.equal(actual.runs[0].result,'passed');
  assert.ok(!JSON.stringify(actual).includes('é漢字'));
} finally {rmSync(dir,{recursive:true,force:true});}
console.log('Git journal integration fixture passed.');

// Real journal run shapes: write has ticket only; PR actors have branch only.
const writer=(sec,bench=1)=>({...run('write',sec,bench),pr:undefined,head:undefined,tree:undefined,ticket:'T-0337'});
const review=(role,sec,bench,pr=42)=>run(role,sec,bench,{pr,ticket:undefined,branch:'task/T-0337-private-slug'});
const handoff=[
  snap(0,'seed',{}),
  snap(1,'take write-T-0337',{'write-T-0337':writer(1)}),
  snap(2,'running write-T-0337',{'write-T-0337':{...writer(1),runningAt:t(2)}}),
  snap(3,'write-T-0337 done',{}),
  snap(4,'take review-private',{s:review('spec',4,4)}),
  snap(5,'s pass',{}),
  snap(6,'take rule-private',{r:review('rule',6,5)}),
  snap(7,'r pass',{}),
  snap(8,'take grouped gate',{g:run('gate',8,undefined,{branch:'task/T-0337-private-slug',members:[{pr:42,head:'private-head',tree:'private-tree'},{pr:43,head:'other-private-head',tree:'other-private-tree'}]})}),
  snap(9,'g pass (2 PRs)',{}),
  snap(10,'take merge',{m:review('merge',10,6)}),
  snap(12,'machine',{}),
];
const h=project(handoff,t(13),13000);
assert.equal(h.runs[0].pipeline,h.runs[1].pipeline);
assert.equal(h.runs[0].pipeline,h.runs[2].pipeline);
assert.equal(h.edges.filter(e=>e.kind==='publish_to_review').length,2);
assert.equal(h.edges.filter(e=>e.kind==='review_to_gate').length,2);
assert.equal(h.edges.filter(e=>e.kind==='passed_to_merge').length,1);
assert.equal(h.runs.find(r=>r.role==='gate').relatedPipelines.length,1);
assert.equal(h.runs.find(r=>r.role==='merge').runningAt,t(10));
assert.equal(h.runs.find(r=>r.role==='merge').result,'ended');
assert.ok(!JSON.stringify(h).includes('private'));
assert.ok(!JSON.stringify(h).includes('branch'));
const ambiguous=project([...handoff,snap(13,'take competing review',{x:review('rule',13,5,44)})],t(14),14000);
assert.equal(ambiguous.edges.filter(e=>e.kind==='publish_to_review').length,0);
assert.notEqual(ambiguous.runs[0].pipeline,ambiguous.runs[1].pipeline);
assert.equal(ambiguous.runs[0].id,h.runs[0].id);
const retry=project([...handoff,snap(13,'take write-T-0337',{'write-T-0337':writer(13)})],t(14),14000);
assert.equal(retry.edges.filter(e=>e.kind==='publish_to_review').length,0);
assert.throws(()=>validate({...h,runs:h.runs.map(r=>r.role==='gate'?{...r,relatedPipelines:['P1234567890abcdef']}:r)}));
console.log('Real-shape publication handoff, ambiguity, grouped gate, and merge fixtures passed.');

// Seven-day strict boundary: seed preserves an existing run, but visible spans
// are clipped to the selected window and the alias does not depend on clipping.
const WEEK=7*86_400_000;
const weekEnd=ms+WEEK, weekStart=ms;
const boundary=project([
  snap(-3,'take a',{a:run('spec',-3,4)}),
  snap(-2,'running a',{a:run('spec',-3,4,{runningAt:t(-2)})}),
  snap(0,'machine',{a:run('spec',-3,4,{runningAt:t(-2)})}),
  snap(1,'a pass',{}),
],weekEnd);
assert.equal(boundary.end-boundary.start,WEEK);
assert.equal(boundary.runs[0].takenAt,weekStart);
assert.equal(boundary.runs[0].runningAt,weekStart);
assert.equal(boundary.runs[0].end,t(1));
assert.equal(boundary.runs[0].id,project([snap(-3,'take a',{a:run('spec',-3,4)}),snap(1,'a pass',{})],t(2),5000).runs[0].id);
assert.throws(()=>project([],weekEnd,WEEK+1));
assert.throws(()=>validate({...boundary,start:weekStart-1}));
const seedDir=mkdtempSync(join(tmpdir(),'timeline-week-seed-'));
try {
  const g=(args,env={})=>execFileSync('git',['-C',seedDir,...args],{env:{...process.env,...env},stdio:'pipe'}).toString().trim();
  g(['init','-q']);g(['config','user.email','fixture@example.invalid']);g(['config','user.name','Fixture']);
  const commit=(at,subject,runs)=>{
    writeFileSync(join(seedDir,'loop-state.json'),JSON.stringify({runs}));
    g(['add','loop-state.json']);
    const when=new Date(at).toISOString();
    g(['commit','--allow-empty','-qm',subject],{GIT_AUTHOR_DATE:when,GIT_COMMITTER_DATE:when});
  };
  commit(t(-10),'older excluded',{});
  commit(t(-2),'seed a',{a:run('spec',-2,4)});
  commit(t(0),'boundary',{a:run('spec',-2,4)});
  commit(t(1),'a pass',{});
  g(['update-ref','refs/remotes/origin/agent-loop',g(['rev-parse','HEAD'])]);
  const rows=journal(seedDir,weekEnd);
  assert.deepEqual(rows.map(r=>r.subject),['seed a','boundary','a pass']);
  assert.equal(project(rows,weekEnd).runs[0].takenAt,weekStart);
} finally {rmSync(seedDir,{recursive:true,force:true});}
const sameSecond=project([
  {at:t(1),subject:'take a',state:{runs:{a:{...run('spec',1,4),takenAt:t(1)+200}}}},
  {at:t(1),subject:'a pass',state:{runs:{}}},
],t(2),2000);
assert.equal(sameSecond.runs[0].end,t(1)+200);
const many=[];
for(let i=0;i<20_000;i++){
  const n=i*20;
  many.push(snap(n,'take a',{a:run('spec',n,4)}),snap(n+1,'a pass',{}));
}
const started=performance.now();
const big=project(many,t(400_000));
assert.equal(big.runs.length,20_000);
assert.equal(big.edges.length,0);
console.log('Seven-day boundary, Git seed and 20,000-run indexed projection passed in '+Math.round(performance.now()-started)+' ms.');

// Third implementer and remote gate can coexist without a collision. Old
// bench-7 gap semantics and gate event IDs are stable across the upgrade.
const third=project([
  snap(0,'seed',{}),
  snap(1,'take gate',{g:run('gate',1,undefined,{runningAt:t(1)})}),
  snap(2,'take write',{g:run('gate',1,undefined,{runningAt:t(1)}),w:run('write',2,7,{runningAt:t(2)})}),
  snap(3,'machine',{g:run('gate',1,undefined,{runningAt:t(1)}),w:run('write',2,7,{runningAt:t(2)})}),
],t(4),4000);
const beforeThird=project([snap(0,'seed',{}),snap(1,'take gate',{g:run('gate',1,undefined,{runningAt:t(1)})}),snap(3,'machine',{g:run('gate',1,undefined,{runningAt:t(1)})})],t(4),4000);
assert.equal(beforeThird.bench7Since,undefined);
assert.equal(third.bench7Since,t(2));
assert.equal(third.runs.find(r=>r.role==='gate').id,beforeThird.runs[0].id);
assert.equal(third.runs.find(r=>r.role==='write').bench,7);
assert.equal(third.runs.find(r=>r.role==='gate').bench,undefined);
assert.deepEqual(third.unknown.filter(u=>u.bench===7),[{bench:7,start:t(0),end:t(2)},{bench:7,start:t(3),end:t(4)}]);
assert.deepEqual(third.unknown.filter(u=>u.bench===8),[{bench:8,start:t(3),end:t(4)}]);
assert.throws(()=>validate({...third,bench7Since:undefined}));
assert.throws(()=>validate({...third,bench7Since:t(3)}));
assert.throws(()=>validate({...third,runs:third.runs.map(r=>r.bench===7?{...r,role:'planner'}:r)}));
assert.throws(()=>validate({...third,unknown:third.unknown.map(u=>u.bench===8?{...u,bench:9}:u)}));
console.log('Legacy gate and simultaneous third implementer fixtures passed.');

// Writers and fixers are numbered apart and there can be two reviewers, so a bench can hold several agents.
const shared=project([
  {at:t(1),state:{runs:{}}},
  {at:t(2),state:{runs:{'write-T-0337':writer(2),'fix-43':run('fix',2,1,{pr:43}),'spec-44':run('spec',2,4,{pr:44}),'spec-45':run('spec',2,4,{pr:45})}}},
  {at:t(3),state:{runs:{'fix-43':run('fix',2,1,{pr:43})}}},
],t(3),3000);
assert.deepEqual(shared.runs.map(r=>r.role).sort(),['fix','spec','spec','write']);
assert.equal(new Set(shared.runs.map(r=>r.id)).size,4);
assert.deepEqual(shared.unknown.filter(u=>u.end>t(1)),[],'agents that share a bench are known activity');
console.log('Shared bench fixtures passed.');

// New evidence: same reservation can turn into an exhaustive fallback; only an
// exact terminal digest/tree can override it. No correlation fields leak.
const kindRun=(sec,mode,effective,extras={})=>run('gate',sec,undefined,{
  qualification:{mode,effective,tree:'private-integrated-tree'},
  qualificationDigest:'private-digest',runningAt:t(sec),...extras,
});
const typed=project([
  snap(0,'seed',{}),
  snap(1,'take partial',{partial:kindRun(1,'targeted','targeted')}),
  {...snap(2,'partial pass',{}),state:{runs:{},gateEvent:{id:'partial',qualification:{mode:'targeted',effective:'full',tree:'private-integrated-tree',digest:'private-digest',targeted:{result:'pass'},full:{result:'pass'}}}}},
  snap(3,'take shadow',{shadow:kindRun(3,'shadow','targeted')}),
  snap(4,'shadow pass',{}),
  snap(5,'take plan',{plan:run('gate',5,undefined,{plan:true,runningAt:t(5)})}),
  snap(6,'plan pass',{}),
  snap(7,'take legacy',{legacy:run('gate',7,undefined,{runningAt:t(7)})}),
  snap(8,'legacy pass',{}),
  snap(9,'take target',{target:kindRun(9,'targeted','targeted')}),
  {...snap(10,'target pass',{}),state:{runs:{},gateEvent:{id:'target',qualification:{mode:'targeted',effective:'full',tree:'wrong-tree',digest:'private-digest',full:{result:'pass'}}}}},
],t(10),10000);
assert.deepEqual(typed.runs.map(r=>r.gateKind),['full','shadow','plan',undefined,'targeted']);
assert.ok(!JSON.stringify(typed).includes('private-integrated-tree'));
assert.ok(!JSON.stringify(typed).includes('private-digest'));
assert.throws(()=>validate({...typed,runs:typed.runs.map(r=>({...r,gateKind:'private-digest'}))}));
