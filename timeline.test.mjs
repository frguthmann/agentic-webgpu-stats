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
