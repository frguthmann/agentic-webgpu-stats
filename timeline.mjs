// Public projection of the private loop journal. No private strings are emitted.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY = 86_400_000;
const MAX_GAP = 600_000;
const ROLES = new Set(['planner','write','fix','spec','rule','gate','merge']);
const RESULTS = new Set(['passed','failed','done','merged','ended','in_progress']);
const KINDS = new Set(['review_to_gate','passed_to_merge','review_to_fix']);
const ticketId = x => typeof x === 'string' && /^T-[0-9]{4}$/.test(x);
const positive = x => Number.isSafeInteger(x) && x > 0;
const time = x => Number.isSafeInteger(x) && x >= 0;
const benchId = x => positive(x) && x <= 6;
const prHref = n => 'https://github.com/frguthmann/Agentic_WebGPU/pull/'+n;
const alias = (prefix,...publicParts) => prefix+createHash('sha256').update(JSON.stringify(publicParts)).digest('hex').slice(0,16);
const terminal = (subject,key) => {
  if (!subject.startsWith(key+' ')) return 'ended';
  const rest=subject.slice(key.length+1);
  if (/^pass(?:$| \()/.test(rest)) return 'passed';
  if (/^fail(?:$| \()/.test(rest)) return 'failed';
  if (rest==='done') return 'done';
  if (rest==='merged') return 'merged';
  return 'ended';
};
function readRun(r, at) {
  if (!r || !ROLES.has(r.role) || !time(r.takenAt) || r.takenAt>at) return null;
  if (r.role!=='gate' && !benchId(r.bench)) return null;
  const runningAt = time(r.runningAt) && r.runningAt>=r.takenAt && r.runningAt<=at ? r.runningAt : undefined;
  const pr = positive(r.pr)?r.pr:undefined;
  const ticket=ticketId(r.ticket)?r.ticket:undefined;
  const bench = r.role==='gate'?undefined:r.bench;
  // Aliases use fields already in the public projection, not private names or SHAs.
  const pipeline=alias('P',pr?'pr':ticket?'ticket':'single',pr??ticket??r.takenAt);
  return {id:alias('E',r.role,r.takenAt,bench??7,pipeline),role:r.role,pipeline,
    takenAt:r.takenAt,runningAt,bench,pr,ticket,
    // These are private matching fields, stripped before serialization.
    head:typeof r.head==='string'?r.head:null,tree:typeof r.tree==='string'?r.tree:null};
}
export function project(snapshots, now, duration=DAY) {
  if (!time(now) || !positive(duration) || duration>DAY) throw Error('Invalid timeline window');
  const start=Math.max(0,now-duration), end=now;
  let previous=null, observedThrough=null, previousInvalid=false;
  const open=new Map(), completed=[], unknown=[];
  function missing(a,b,bench) {
    a=Math.max(start,a); b=Math.min(end,b);
    if (b<=a) return;
    if(bench) unknown.push({bench,start:a,end:b});
    else for(let lane=1;lane<=7;lane++) unknown.push({bench:lane,start:a,end:b});
  }
  function finish(r, at, result, stillOpen=false) {
    const until=Math.max(r.takenAt,r.runningAt??0,at);
    if (until<start || r.takenAt>end) return;
    completed.push({...r,end:Math.min(end,until),result,...(stillOpen?{open:true}:{})});
  }
  for(const snapshot of snapshots) {
    if(!time(snapshot.at)||snapshot.at>now||!snapshot.state?.runs||typeof snapshot.state.runs!=='object'||Array.isArray(snapshot.state.runs)) throw Error('Invalid journal snapshot');
    // Git timestamps have one-second resolution; a recorded run can carry milliseconds in that second.
    const at=Math.min(now, Math.max(snapshot.at, ...Object.values(snapshot.state.runs).flatMap(r=>[r?.takenAt,r?.runningAt].filter(t=>time(t)&&t<=snapshot.at+999&&t<=now))));
    if(previous!==null && at<previous) throw Error('Journal clock moved backwards');
    if(previous===null) missing(start,at);
    else if(at-previous>MAX_GAP || previousInvalid) missing(previous,at);
    const next=new Map(), used=new Set();
    let invalid=false;
    for(const [key,raw] of Object.entries(snapshot.state.runs)) {
      if(raw?.role==='atelier') continue; // non-lane role
      if(!ROLES.has(raw?.role)){invalid=true;continue;}
      const r=readRun(raw,at);
      if(!r){invalid=true;continue;}
      const lane=r.bench??7;
      if(used.has(lane)) invalid=true;
      used.add(lane);
      const old=open.get(key);
      if(old && old.id===r.id) {
        if(old.runningAt!==undefined && r.runningAt!==undefined && old.runningAt!==r.runningAt) invalid=true;
        r.runningAt??=old.runningAt; // retain directly observed running transition
      }
      next.set(key,r);
    }
    if(invalid && previous!==null) missing(previous,at);
    for(const [key,r] of open){
      if(next.get(key)?.id!==r.id) finish(r,at,terminal(snapshot.subject??'',key));
    }
    open.clear();
    for(const [key,r] of next) open.set(key,r);
    previous=observedThrough=at;
    previousInvalid=invalid;
  }
  if(observedThrough===null) missing(start,end);
  else {
    missing(observedThrough,end);
    for(const r of open.values()) finish(r,observedThrough,'in_progress',true);
  }
  // Compact overlaps on each lane. Unknown spans override work and idle in the UI.
  const compact=[];
  for(let bench=1;bench<=7;bench++) {
    for(const u of unknown.filter(x=>x.bench===bench).sort((a,b)=>a.start-b.start)) {
      const last=compact.at(-1);
      if(last?.bench===bench && last.end>=u.start) last.end=Math.max(last.end,u.end);
      else compact.push({...u});
    }
  }
  completed.sort((a,b)=>a.takenAt-b.takenAt||a.id.localeCompare(b.id));
  const edges=[];
  for(let i=0;i<completed.length;i++){
    const b=completed[i];
    if(!b.pr || !b.head) continue;
    // Use matching observed PR heads, plus exact tested tree for gates and merges.
    // Mere timing or pipeline proximity is not enough to create a dependency.
    const eligible=completed.slice(0,i).filter(a=>a.pr===b.pr&&a.head===b.head&&a.end<=b.takenAt&&!a.open);
    const add=(a,kind)=>{if(a) edges.push({from:a.id,to:b.id,kind});};
    if(b.role==='gate' && b.tree){
      for(const role of ['spec','rule']) add(eligible.findLast(a=>a.role===role&&a.result==='passed'&&a.tree===b.tree),'review_to_gate');
    }
    if(b.role==='merge' && b.tree) add(eligible.findLast(a=>a.role==='gate'&&a.result==='passed'&&a.tree===b.tree),'passed_to_merge');
    // A failed review preceding a fix is not itself proof that it caused the fix; omit the edge.
  }
  const pipelines=new Map();
  const runs=completed.map(r=>{
    const p=pipelines.get(r.pipeline)??{alias:r.pipeline};
    if(r.pr){p.pr=r.pr;p.prUrl=prHref(r.pr);}
    if(r.ticket)p.ticket=r.ticket;
    pipelines.set(r.pipeline,p);
    return {id:r.id,key:r.id,role:r.role,pipeline:r.pipeline,takenAt:r.takenAt,end:r.end,result:r.result,
      ...(r.bench!==undefined?{bench:r.bench}:{}),...(r.runningAt!==undefined?{runningAt:r.runningAt}:{}),
      ...(r.open?{open:true}:{})};
  });
  const result={start,end,observedThrough,runs,edges,observations:[],pipelines:[...pipelines.values()],unknown:compact};
  validate(result);
  return result;
}
const publicAlias = (s,prefix)=>typeof s==='string' && new RegExp('^'+prefix+'[a-f0-9]{16}$').test(s);
const allowed=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k));
export function validate(d) {
  const ok=(v)=>{if(!v)throw Error('Rejected public timeline schema');};
  ok(allowed(d,['start','end','observedThrough','runs','edges','observations','pipelines','unknown']));
  ok(time(d.start)&&time(d.end)&&d.end>=d.start&&d.end-d.start<=DAY);
  ok(d.observedThrough===null||(time(d.observedThrough)&&d.observedThrough<=d.end));
  for(const k of ['runs','edges','observations','pipelines','unknown'])ok(Array.isArray(d[k]));
  ok(d.observations.length===0); // No backlog counts are inferred from unrelated state fields.
  const ps=new Set(),ids=new Set();
  for(const p of d.pipelines){
    ok(allowed(p,['alias','pr','prUrl','ticket'])&&publicAlias(p.alias,'P')&&!ps.has(p.alias));
    ok(p.pr===undefined?p.prUrl===undefined:positive(p.pr)&&p.prUrl===prHref(p.pr));
    ok(p.ticket===undefined||ticketId(p.ticket));ps.add(p.alias);
  }
  for(const r of d.runs){
    ok(allowed(r,['id','key','role','pipeline','takenAt','end','result','bench','runningAt','open']));
    ok(publicAlias(r.id,'E')&&r.key===r.id&&!ids.has(r.id)&&ROLES.has(r.role)&&ps.has(r.pipeline)&&RESULTS.has(r.result));
    ok(time(r.takenAt)&&time(r.end)&&r.takenAt<=r.end&&r.end<=d.end);
    ok(r.role==='gate'?r.bench===undefined:benchId(r.bench));
    ok(r.runningAt===undefined||(time(r.runningAt)&&r.runningAt>=r.takenAt&&r.runningAt<=r.end));
    ok(r.open===undefined?r.result!=='in_progress':r.open===true&&r.result==='in_progress'&&r.end===d.observedThrough);
    ids.add(r.id);
  }
  for(const e of d.edges)ok(allowed(e,['from','to','kind'])&&ids.has(e.from)&&ids.has(e.to)&&KINDS.has(e.kind));
  for(const u of d.unknown)ok(allowed(u,['bench','start','end'])&&positive(u.bench)&&u.bench<=7&&time(u.start)&&time(u.end)&&u.start>=d.start&&u.end<=d.end&&u.start<u.end);
  return d;
}
function git(root,args,options={}) {
  const r=spawnSync('git',['-C',root,...args],{maxBuffer:128*1024*1024,...options});
  if(r.status!==0)throw Error('Unable to read timeline journal');
  return r.stdout;
}
export function journal(root,now){
  // Non-shallow clone already used by the Numbers workflow. Include a seed state before the window.
  const rows=git(root,['log','--first-parent','--reverse','--format=%H%x09%ct%x09%s','refs/remotes/origin/agent-loop'],{encoding:'utf8'}).trim().split('\n').filter(Boolean).map(line=>{
    const m=/^([a-f0-9]{40})\t(\d+)\t(.*)$/.exec(line);
    if(!m)throw Error('Unexpected journal log format');
    return {sha:m[1],at:Number(m[2])*1000,subject:m[3]};
  });
  const first=rows.findIndex(row=>row.at>=now-DAY);
  const recent=first<0?rows.slice(-1):rows.slice(Math.max(0,first-1));
  const snapshots=[];
  // Batch Git objects, parse byte lengths (not character lengths); never log contents.
  for(let i=0;i<recent.length;i+=100){
    const part=recent.slice(i,i+100);
    const bytes=git(root,['cat-file','--batch'],{input:part.map(r=>r.sha+':loop-state.json\n').join('')});
    let off=0;
    for(const row of part){
      const nl=bytes.indexOf(10,off);
      const m=/^[a-f0-9]{40} blob (\d+)$/.exec(bytes.subarray(off,nl).toString('ascii'));
      if(nl<off||!m)throw Error('Missing journal snapshot');
      const length=Number(m[1]);off=nl+1;
      const state=JSON.parse(bytes.subarray(off,off+length).toString('utf8'));
      off+=length;
      if(bytes[off++]!==10)throw Error('Malformed journal snapshot');
      snapshots.push({at:row.at,subject:row.subject,state});
    }
  }
  return snapshots;
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  try{
    const now=Date.now(),out=process.argv[3];
    if(!out||!process.argv[2])throw Error('Usage: node timeline.mjs ENGINE_DIR OUTPUT');
    const data=project(journal(process.argv[2],now),now);
    writeFileSync(out+'.tmp',JSON.stringify(data)+'\n');
    renameSync(out+'.tmp',out);
    console.log('Public timeline generated.');
  } catch {
    // Errors may include private Git state; keep diagnostic output deliberately generic.
    console.error('Timeline export failed; no new timeline was published.');
    process.exitCode=1;
  }
}
