// Public projection of the private loop journal. No private strings are emitted.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WEEK = 7 * 86_400_000;
const MAX_GAP = 600_000;
const ROLES = new Set(['planner','write','fix','spec','rule','gate','merge']);
const RESULTS = new Set(['passed','failed','done','merged','ended','in_progress']);
const GATE_KINDS = new Set(['targeted','full','shadow','plan']);
const KINDS = new Set(['review_to_gate','passed_to_merge','publish_to_review']);
const ticketId = x => typeof x === 'string' && /^T-[0-9]{4}$/.test(x);
const positive = x => Number.isSafeInteger(x) && x > 0;
const time = x => Number.isSafeInteger(x) && x >= 0;
const expectedBench={planner:[3],write:[1,2,7],fix:[1,2,7],spec:[4],rule:[5],merge:[6]};
// The loop runs at most this many agents at once, each in a place of its own.
const MAX_AGENTS=6;
const placeId=x=>positive(x)&&x<=MAX_AGENTS;
const benchId=(role,x,limit=7)=>positive(x)&&x<=limit&&expectedBench[role]?.includes(x);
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
// A daily gate qualifies main, not a PR or batch. Its terminal evidence lives
// in the daily snapshot, not the normal "<id> pass/fail" journal subject.
function dailyResult(state,key,r,at) {
  const a=state.daily?.lastAttempt;
  if(key!=='gate-daily'||!r.daily||r.runningAt===undefined||!a||r.token===null||
    a.token!==r.token||a.sha!==r.tip||a.tree!==r.tree||!time(a.at)||
    a.at<r.runningAt||a.at>at+999) return 'ended';
  return a.result==='pass'?'passed':a.result==='fail'?'failed':'ended';
}
// A reservation records its intended qualification. A matching terminal witness
// can supersede that classification (e.g. a targeted attempt escalated to full).
// Only the bounded kind is emitted; tree and digest are private correlation fields.
function gateKind(r) {
  if(r.role!=='gate')return undefined;
  if(r.daily===true)return 'full';
  if(r.plan===true)return 'plan';
  const q=r.qualification;
  if(q?.mode==='shadow'&&q.effective==='targeted')return 'shadow';
  if(q?.effective==='full'&&['targeted','shadow'].includes(q.mode))return 'full';
  if(q?.mode==='targeted'&&q.effective==='targeted')return 'targeted';
  return undefined;
}
function terminalGateKind(state,key,r) {
  if(r.role!=='gate'||r.daily||r.gateKind==='plan')return r.gateKind;
  const event=state.gateEvent,q=event?.qualification;
  if(event?.id!==key||!q||!r.qualTree||!r.qualDigest||q.tree!==r.qualTree||q.digest!==r.qualDigest)return r.gateKind;
  if(q.mode==='shadow'&&q.targeted&&q.full)return 'shadow';
  if(q.full&&q.effective==='full')return 'full';
  if(q.targeted&&q.effective==='targeted'&&!q.full)return 'targeted';
  return r.gateKind;
}
function readRun(r, at) {
  if (!r || !ROLES.has(r.role) || !time(r.takenAt) || r.takenAt>at) return null;
  if (r.role!=='gate' && !benchId(r.role,r.bench)) return null;
  const runningAt = time(r.runningAt) && r.runningAt>=r.takenAt && r.runningAt<=at ? r.runningAt : r.role==='merge'?r.takenAt:undefined;
  const pr = positive(r.pr)?r.pr:undefined;
  const fromBranch=typeof r.branch==='string'?/^task\/(T-[0-9]{4})-/.exec(r.branch)?.[1]:undefined;
  const direct=ticketId(r.ticket)?r.ticket:undefined;
  const ticket=direct&&fromBranch&&direct!==fromBranch?undefined:direct??fromBranch;
  const bench = r.role==='gate'?undefined:r.bench;
  // Aliases use fields already in the public projection, not private names or SHAs.
  const members=r.role==='gate'&&Array.isArray(r.members)?r.members.filter(m=>positive(m?.pr)&&typeof m.head==='string'&&typeof m.tree==='string').map(m=>({pr:m.pr,head:m.head,tree:m.tree})):[];
  return {id:alias('E',r.role,r.takenAt,bench??7,pr??ticket??null),role:r.role,
    takenAt:r.takenAt,runningAt,bench,pr,ticket,place:r.role!=='gate'&&r.role!=='merge'&&placeId(r.place)?r.place:undefined,
    token:typeof r.token==='string'?r.token:null,
    daily:r.role==='gate'&&r.daily===true&&pr===undefined&&ticket===undefined&&Array.isArray(r.members)&&r.members.length===0&&typeof r.tip==='string'&&typeof r.tree==='string',
    tip:typeof r.tip==='string'?r.tip:null,gateKind:gateKind(r),
    qualTree:typeof r.qualification?.tree==='string'?r.qualification.tree:null,
    qualDigest:typeof r.qualificationDigest==='string'?r.qualificationDigest:null,
    // These are private matching fields, stripped before serialization.
    head:typeof r.head==='string'?r.head:null,tree:typeof r.tree==='string'?r.tree:null,members};
}
// The loop keeps the times an agent gave only in the commit of its report, with the id and token of that launch. The clocks
// of two machines can differ by some seconds, so a time just outside the reservation moves to its edge.
function workOf(worked,key,r,at){
  if(!worked||worked.id!==key||r.token===null||worked.token!==r.token||!time(worked.began)||!time(worked.ended))return {};
  const inside=x=>Math.min(at,Math.max(r.takenAt,x)),began=inside(worked.began),ended=inside(worked.ended);
  return ended>began?{began,ended}:{};
}
// Coordinator observations are an elapsed lifecycle bound, never exact work. The exact
// launch token and an independently confirmed start must agree with the closed run.
// D-0010's producer clamps a floored same-second launch to the reservation's millisecond time.
function observedOf(worked,key,r,at){
  if(!worked||worked.id!==key||r.token===null||worked.token!==r.token||r.runningAt===undefined||
    ['gate','merge'].includes(r.role)||!time(worked.launchedAt)||!time(worked.returnedAt)||
    worked.launchedAt<r.takenAt||worked.launchedAt>r.runningAt||worked.returnedAt>at+999)return {};
  const inside=x=>Math.min(at,Math.max(r.takenAt,x)),observedStart=inside(worked.launchedAt),observedEnd=inside(worked.returnedAt);
  return observedEnd>observedStart?{observedStart,observedEnd}:{};
}
export function project(snapshots, now, duration=WEEK) {
  if (!time(now) || !positive(duration) || duration>WEEK) throw Error('Invalid timeline window');
  const start=Math.max(0,now-duration), end=now;
  let previous=null, observedThrough=null, previousInvalid=false, bench7Since=null;
  // Internally the remote gate is always lane 8. Keep its original alias
  // salt (7) for stable historical event IDs; the role separates the IDs.
  const open=new Map(), completed=[], unknown=[];
  function missing(a,b,bench) {
    a=Math.max(start,a); b=Math.min(end,b);
    if (b<=a) return;
    if(bench) unknown.push({bench,start:a,end:b});
    else for(let lane=1;lane<=8;lane++) unknown.push({bench:lane,start:a,end:b});
  }
  function finish(r, at, result, stillOpen=false) {
    const until=Math.max(r.takenAt,r.runningAt??0,at);
    if (until<=start || r.takenAt>end) return;
    completed.push({...r,end:Math.min(end,until),result,...(stillOpen?{open:true}:{})});
  }
  for(const snapshot of snapshots) {
    if(!time(snapshot.at)||snapshot.at>now||!snapshot.state?.runs||typeof snapshot.state.runs!=='object'||Array.isArray(snapshot.state.runs)) throw Error('Invalid journal snapshot');
    // Git timestamps have one-second resolution; a recorded run can carry milliseconds in that second.
    const at=Math.min(now, Math.max(previous??0,snapshot.at, ...Object.values(snapshot.state.runs).flatMap(r=>[r?.takenAt,r?.runningAt].filter(t=>time(t)&&t<=snapshot.at+999&&t<=now))));
    const clockMovedBack=previous!==null&&snapshot.at<Math.floor(previous/1000)*1000;
    if(previous===null) missing(start,at);
    else if(at-previous>MAX_GAP || previousInvalid) missing(previous,at);
    const next=new Map();
    let invalid=clockMovedBack;
    for(const [key,raw] of Object.entries(snapshot.state.runs)) {
      if(raw?.role==='atelier') continue; // non-lane role
      if(!ROLES.has(raw?.role)){invalid=true;continue;}
      const r=readRun(raw,at);
      if(!r){invalid=true;continue;}
      if(r.bench===7)bench7Since=Math.min(bench7Since??Infinity,Math.max(start,r.takenAt));
      // Several agents can share a bench: the loop numbers writers and fixers apart.
      const old=open.get(key);
      if(old && old.id===r.id) {
        if(old.runningAt!==undefined && r.runningAt!==undefined && old.runningAt!==r.runningAt) invalid=true;
        r.runningAt??=old.runningAt; // retain directly observed running transition
      }
      next.set(key,r);
    }
    if(invalid && previous!==null) missing(previous,at);
    for(const [key,r] of open){
      if(next.get(key)?.id!==r.id) {
        const result=r.daily?dailyResult(snapshot.state,key,r,at):terminal(snapshot.subject??'',key);
        finish({...r,gateKind:terminalGateKind(snapshot.state,key,r),...workOf(snapshot.state.worked,key,r,at),...observedOf(snapshot.state.observedWork,key,r,at),explicitWriteDone:r.role==='write'&&key==='write-'+r.ticket&&result==='done'},at,result);
      }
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
  if(bench7Since!==null)missing(start,bench7Since,7);
  const compact=[];
  for(let bench=1;bench<=8;bench++) {
    // The historical wire format used 7 exclusively for gate coverage.
    // The explicit new field disambiguates it from a real implementer.
    if(bench===7&&bench7Since===null)continue;
    for(const u of unknown.filter(x=>x.bench===bench).sort((a,b)=>a.start-b.start)) {
      const last=compact.at(-1);
      if(last?.bench===bench && last.end>=u.start) last.end=Math.max(last.end,u.end);
      else compact.push({...u});
    }
  }
  completed.sort((a,b)=>a.takenAt-b.takenAt||a.id.localeCompare(b.id));
  // Ticket/PR identity is inferred only from the strict task branch convention or
  // an explicit ticket in the journal. Both directions must be unambiguous.
  const ticketPrs=new Map(), prTickets=new Map();
  const link=(map,key,value)=>{const values=map.get(key)??new Set();values.add(value);map.set(key,values);};
  for(const r of completed)if(r.ticket&&r.pr){link(ticketPrs,r.ticket,r.pr);link(prTickets,r.pr,r.ticket);}
  const unique=(map,k)=>map.get(k)?.size===1?[...map.get(k)][0]:undefined;
  const canonical=(pr,ticket,at)=>{
    const t=ticket??(pr?unique(prTickets,pr):undefined);
    const p=t?unique(ticketPrs,t):undefined;
    // A ticket without a PR observation still has a useful independent pipeline.
    if(t&&(!pr||p===pr)&&(!p||unique(prTickets,p)===t)&&(!ticketPrs.has(t)||p))
      return {alias:alias('P','ticket',t),ticket:t,...(p?{pr:p,prUrl:prHref(p)}:{})};
    if(pr)return {alias:alias('P','pr',pr),pr,prUrl:prHref(pr)};
    if(ticket)return {alias:alias('P','ticket',ticket),ticket};
    return {alias:alias('P','single',at)};
  };
  const pipelines=new Map();
  const register=p=>{pipelines.set(p.alias,p);return p.alias;};
  for(const r of completed) {
    r.pipeline=register(canonical(r.pr,r.ticket,r.takenAt));
    const related=[...new Set(r.members.map(m=>register(canonical(m.pr,undefined,r.takenAt))))].filter(p=>p!==r.pipeline);
    if(related.length)r.relatedPipelines=related.sort();
  }
  const edges=[], edgeKeys=new Set();
  const add=(a,b,kind)=>{
    if(!a||a.takenAt>=b.takenAt)return;
    const k=JSON.stringify([a.id,b.id,kind]);if(edgeKeys.has(k))return;
    edgeKeys.add(k);edges.push({from:a.id,to:b.id,kind});
  };
  // Sweep by completion time and index exact evidence. This avoids scanning all
  // earlier runs for each event over a seven-day journal.
  const key=(...parts)=>JSON.stringify(parts);
  const reviewDone=new Map(), gateDone=new Map(), reviewSeen=new Map(), writesByTicket=new Map();
  for(const r of completed)if(r.role==='write'&&r.ticket){
    const writes=writesByTicket.get(r.ticket)??[];writes.push(r);writesByTicket.set(r.ticket,writes);
  }
  const byEnd=completed.filter(a=>!a.open).sort((a,b)=>a.end-b.end||a.takenAt-b.takenAt||a.id.localeCompare(b.id));
  let cursor=0;
  function index(a){
    if((a.role==='spec'||a.role==='rule')&&a.pr){
      if(a.result==='passed'&&a.head&&a.tree)
        reviewDone.set(key(a.role,a.pr,a.head,a.tree),a);
    }
    if(a.role==='gate'&&a.result==='passed'){
      const members=a.members.length?a.members:(a.pr&&a.head&&a.tree?[a]:[]);
      for(const m of members)gateDone.set(key(m.pr,m.head,m.tree),a);
    }
  }
  for(const b of completed){
    while(cursor<byEnd.length&&byEnd[cursor].end<=b.takenAt){
      // At equal timestamps, add() rejects a dependency unless the source
      // began earlier. No ordering is fabricated for simultaneous zero spans.
      index(byEnd[cursor++]);
    }
    if(b.role==='gate'){
      const members=b.members.length?b.members:(b.pr&&b.head&&b.tree?[b]:[]);
      for(const m of members)for(const role of ['spec','rule'])
        add(reviewDone.get(key(role,m.pr,m.head,m.tree)),b,'review_to_gate');
    }
    if(b.role==='merge'&&b.pr&&b.head&&b.tree)
      add(gateDone.get(key(b.pr,b.head,b.tree)),b,'passed_to_merge');
    // Publication handoff: a unique completed writer for an unambiguous ticket/PR,
    // with an explicit done journal answer. No unrecorded output SHA is claimed.
    if((b.role==='spec'||b.role==='rule')&&b.pr){
      const p=pipelines.get(b.pipeline);
      const writes=p?.ticket?writesByTicket.get(p.ticket)??[]:[];
      if(p?.pr===b.pr&&writes.length===1&&writes[0].explicitWriteDone&&writes[0].end<=b.takenAt&&!writes[0].open){
        const prevReview=reviewSeen.get(key(b.role,b.pr));
        if(prevReview===undefined||prevReview<writes[0].end)add(writes[0],b,'publish_to_review');
      }
      reviewSeen.set(key(b.role,b.pr),Math.max(reviewSeen.get(key(b.role,b.pr))??0,b.takenAt));
    }
  }
  const runs=completed.map(r=>({id:r.id,key:r.id,role:r.role,pipeline:r.pipeline,takenAt:Math.max(start,r.takenAt),end:r.end,result:r.result,
    ...(r.bench!==undefined?{bench:r.bench}:{}),...(r.runningAt!==undefined?{runningAt:Math.max(start,r.runningAt)}:{}),
    ...(r.place!==undefined?{place:r.place}:{}),...(r.ended>start?{began:Math.max(start,r.began),ended:Math.min(end,r.ended)}:{}),
    ...(r.observedEnd>start?{observedStart:Math.max(start,r.observedStart),observedEnd:Math.min(end,r.observedEnd)}:{}),
    ...(r.relatedPipelines?{relatedPipelines:r.relatedPipelines}:{}),...(r.daily?{daily:true}:{}),...(r.gateKind?{gateKind:r.gateKind}:{}),...(r.open?{open:true}:{})}));
  const result={start,end,observedThrough,runs,edges,observations:[],pipelines:[...pipelines.values()],
    ...(bench7Since!==null?{bench7Since}:{}),
    unknown:bench7Since!==null?compact:compact.map(u=>u.bench===8?{...u,bench:7}:u)};
  validate(result);
  return result;
}
const publicAlias = (s,prefix)=>typeof s==='string' && new RegExp('^'+prefix+'[a-f0-9]{16}$').test(s);
const allowed=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k));
export function validate(d) {
  const ok=(v)=>{if(!v)throw Error('Rejected public timeline schema');};
  ok(allowed(d,['start','end','observedThrough','runs','edges','observations','pipelines','unknown','bench7Since']));
  ok(time(d.start)&&time(d.end)&&d.end>=d.start&&d.end-d.start<=WEEK);
  const extended=d.bench7Since!==undefined;
  ok(!extended||(time(d.bench7Since)&&d.bench7Since>=d.start&&d.observedThrough!==null&&d.bench7Since<=d.observedThrough));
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
    ok(allowed(r,['id','key','role','pipeline','takenAt','end','result','bench','runningAt','open','relatedPipelines','place','began','ended','observedStart','observedEnd','daily','gateKind']));
    ok(publicAlias(r.id,'E')&&r.key===r.id&&!ids.has(r.id)&&ROLES.has(r.role)&&ps.has(r.pipeline)&&RESULTS.has(r.result));
    ok(time(r.takenAt)&&time(r.end)&&r.takenAt>=d.start&&r.takenAt<=r.end&&r.end<=d.end);
    ok(r.role==='gate'?r.bench===undefined:benchId(r.role,r.bench,extended?7:6)&& (r.bench!==7||r.takenAt>=d.bench7Since));
    ok(r.daily===undefined||(r.daily===true&&r.role==='gate'&&r.relatedPipelines===undefined&&d.pipelines.some(p=>p.alias===r.pipeline&&p.pr===undefined&&p.ticket===undefined)));
    ok(r.gateKind===undefined||(r.role==='gate'&&GATE_KINDS.has(r.gateKind)&&(!r.daily||r.gateKind==='full')));
    ok(r.relatedPipelines===undefined||r.role==='gate'&&Array.isArray(r.relatedPipelines)&&r.relatedPipelines.length>0&&new Set(r.relatedPipelines).size===r.relatedPipelines.length&&r.relatedPipelines.every(p=>p!==r.pipeline&&ps.has(p)));
    ok(r.runningAt===undefined||(time(r.runningAt)&&r.runningAt>=r.takenAt&&r.runningAt<=r.end));
    ok(r.place===undefined||r.role!=='gate'&&r.role!=='merge'&&placeId(r.place));
    ok(r.began===undefined?r.ended===undefined:r.open===undefined&&time(r.began)&&time(r.ended)&&r.takenAt<=r.began&&r.began<r.ended&&r.ended<=r.end);
    ok(r.observedStart===undefined?r.observedEnd===undefined:r.open===undefined&&r.runningAt!==undefined&&!['gate','merge'].includes(r.role)&&time(r.observedStart)&&time(r.observedEnd)&&r.takenAt<=r.observedStart&&r.observedStart<=r.runningAt&&r.observedStart<r.observedEnd&&r.observedEnd<=r.end);
    ok(r.open===undefined?r.result!=='in_progress':r.open===true&&r.result==='in_progress'&&r.end===d.observedThrough);
    ids.add(r.id);
  }
  for(const e of d.edges)ok(allowed(e,['from','to','kind'])&&ids.has(e.from)&&ids.has(e.to)&&KINDS.has(e.kind));
  for(const u of d.unknown)ok(allowed(u,['bench','start','end'])&&positive(u.bench)&&u.bench<=(extended?8:7)&&time(u.start)&&time(u.end)&&u.start>=d.start&&u.end<=d.end&&u.start<u.end);
  if(extended){
    if(d.bench7Since>d.start)ok(d.unknown.some(u=>u.bench===7&&u.start===d.start&&u.end>=d.bench7Since));
    const cutoff=Math.max(d.start,d.observedThrough);
    if(cutoff<d.end)for(let bench=1;bench<=8;bench++)ok(d.unknown.some(u=>u.bench===bench&&u.start<=cutoff&&u.end===d.end));
  }
  return d;
}
function git(root,args,options={}) {
  const r=spawnSync('git',['-C',root,...args],{maxBuffer:128*1024*1024,...options});
  if(r.status!==0)throw Error('Unable to read timeline journal');
  return r.stdout;
}
export function journal(root,now){
  // Non-shallow clone already used by the Numbers workflow. Include a seed state before the window.
  const cutoff=Math.max(0,now-WEEK);
  const ref='refs/remotes/origin/agent-loop';
  const format='--format=%H%x09%ct%x09%s';
  const parse=text=>text.trim().split('\n').filter(Boolean).map(line=>{
    const m=/^([a-f0-9]{40})\t(\d+)\t(.*)$/.exec(line);
    if(!m)throw Error('Unexpected journal log format');
    return {sha:m[1],at:Number(m[2])*1000,subject:m[3]};
  });
  // Restrict output to the week and one pre-window anchor; since-as-filter
  // traverses first-parent history without losing newer commits to clock skew.
  const seed=cutoff>0?parse(git(root,['log','--first-parent','-1',format,'--until=@'+Math.floor((cutoff-1)/1000),ref],{encoding:'utf8'})):[];
  const rows=parse(git(root,['log','--first-parent','--reverse',format,'--since-as-filter=@'+Math.floor(cutoff/1000),ref],{encoding:'utf8'}));
  const recent=[...seed,...rows.filter(row=>row.sha!==seed[0]?.sha)];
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
