'use strict';
// This is a view of the existing sanitized projection, not another data source.
// The public feed records PR membership, but not private revisions or commit lists.
function gateQualifications(data, from, to, insights) {
 const prByAlias=new Map(data.pipelines.map(p=>[p.alias,p.pr]));
 const runsByKey=new Map(data.runs.map(r=>[r.key,r]));
 // The feed can mark a reserved merge merely ended. Corroborate an exact
 // journal edge with a confirmed GitHub merge inside that run, using only
 // insights from the same feed generation.
 const mergedAtByPr=new Map();
 if(Date.parse(insights?.generatedAt)===data.end)for(const p of insights.pipelines) {
  if(p.state==='merged'&&Number.isSafeInteger(p.pr)&&Number.isSafeInteger(p.end))
   mergedAtByPr.set(p.pr,p.end);
 }
 const mergesByGate=new Map();
 for(const edge of data.edges) {
  if(edge.kind!=='passed_to_merge')continue;
  const merge=runsByKey.get(edge.to),pr=prByAlias.get(merge?.pipeline);
  if(merge?.role!=='merge'||!pr)continue;
  const mergedAt=merge.result==='merged'?merge.end:mergedAtByPr.get(pr);
  // GitHub merge timestamps are truncated to seconds, unlike reservations.
  if(mergedAt===undefined||mergedAt+999<merge.takenAt||mergedAt>merge.end||mergedAt>to)continue;
  const prs=mergesByGate.get(edge.from)??new Set();
  prs.add(pr);mergesByGate.set(edge.from,prs);
 }
 const seen=new Set(),rows=[];
 const gates=data.runs.filter(r=>r.role==='gate').sort((a,b)=>a.end-b.end||a.takenAt-b.takenAt);
 for(const gate of gates) {
  const members=gate.daily?[]:[gate.pipeline,...(gate.relatedPipelines||[])].map(p=>prByAlias.get(p));
  const prs=[...new Set(members.filter(n=>Number.isSafeInteger(n)&&n>0))];
  const known=members.length===prs.length;
  const repeated=gate.result==='passed'?prs.filter(pr=>seen.has(pr)):[];
  if(gate.result==='passed')for(const pr of prs)seen.add(pr);
  // An open gate is represented at the observed cutoff, not as a completion.
  if(gate.end<from||gate.end>to)continue;
  const count=gate.result==='failed'?0:gate.result==='passed'&&known?prs.length:null;
  const merged=gate.result==='passed'?prs.filter(pr=>mergesByGate.get(gate.key)?.has(pr)):[];
  rows.push({key:gate.key,at:gate.end,result:gate.result,prs,repeated,count,merged,...(gate.daily?{daily:true}:{}),...(gate.gateKind?{gateKind:gate.gateKind}:{})});
 }
 return rows;
}

// Counts the PRs actually being tested, not the queue awaiting a gate or the
// number of successful qualifications. Unknown coverage/identities stay unknown.
function gateLoad(data,from,to,unknown) {
 const prByAlias=new Map(data.pipelines.map(p=>[p.alias,p.pr]));
 const spans=data.runs.filter(r=>r.role==='gate'&&r.runningAt!==undefined&&r.runningAt<to&&r.end>from)
  .map(r=>({start:Math.max(from,r.runningAt),end:Math.min(to,r.end),
   prs:r.daily?[]:[r.pipeline,...(r.relatedPipelines||[])].map(p=>prByAlias.get(p))}))
  .filter(r=>r.end>r.start);
 const gaps=unknown.filter(r=>r.start<to&&r.end>from);
 const points=[...new Set([from,to,...spans.flatMap(r=>[r.start,r.end]),
  ...gaps.flatMap(r=>[Math.max(from,r.start),Math.min(to,r.end)])])].sort((a,b)=>a-b);
 const out=[];
 for(let i=0;i<points.length-1;i++){
  const start=points[i],end=points[i+1];
  const prs=spans.filter(r=>r.start<=start&&r.end>start).flatMap(r=>r.prs);
  const count=gaps.some(r=>r.start<=start&&r.end>start)||prs.some(n=>!Number.isSafeInteger(n)||n<=0)?null:new Set(prs).size;
  if(out.at(-1)?.count===count)out.at(-1).end=end;else out.push({start,end,count});
 }
 return out;
}
