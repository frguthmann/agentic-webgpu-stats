import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { project, validate } from './timeline.mjs';

const context={Date};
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
assert.ok(seen[0].url.startsWith('https://raw.githubusercontent.com/frguthmann/agentic-webgpu-stats/timeline-live/timeline.json?minute='));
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
const abort=new AbortController();setTimeout(()=>abort.abort(),10);
assert.equal((await run('abort',older,abort.signal)).source,'hourly');
console.log('Fast/hourly feed fixtures passed (newest observation, strict schema, CORS URL, fallback, abort, no stale downgrade).');
