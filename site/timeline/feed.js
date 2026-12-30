'use strict';
// A pull from a moving raw branch can stay stale even with a query buster.
// Resolve the public ref sparingly, then read the same immutable commit for
// both files. The raw branch and hourly Pages artifact remain fallbacks.
const FAST_ROOT='https://raw.githubusercontent.com/frguthmann/agentic-webgpu-stats/';
const FAST_REF='refs/heads/timeline-live';
const FAST_REF_URL='https://api.github.com/repos/frguthmann/agentic-webgpu-stats/git/ref/heads/timeline-live';
const HOURLY_TIMELINE='../timeline.json';
const HOURLY_INSIGHTS='insights.json';
const REF_TIMEOUT=1500, REF_INTERVAL=180000, REF_BACKOFF=600000, REF_RATE_BACKOFF=3600000;
let fastCommit=null, nextRefCheck=-Infinity, refLookup=null;
function compareTimeline(a,b){
  return (a.observedThrough??-1)-(b.observedThrough??-1)||a.end-b.end;
}
function fetchOptions(signal, cache='no-store'){
  return {cache,credentials:'omit',signal};
}
async function resolveFastCommit(fetcher, signal, now){
  if(signal?.aborted)return null;
  if(refLookup)return refLookup;
  if(now<nextRefCheck)return fastCommit;
  refLookup=(async()=>{
    const controller=typeof AbortController==='function'?new AbortController():null;
    let timer,cancel,backoff=REF_BACKOFF;
    const deadline=new Promise(resolve=>{
      cancel=()=>{controller?.abort();resolve(null)};
      timer=setTimeout(cancel,REF_TIMEOUT);
      signal?.addEventListener('abort',cancel,{once:true});
    });
    try{
      const request=(async()=>{
        const response=await fetcher(FAST_REF_URL,fetchOptions(controller?.signal??signal));
        if(response.status===403||response.status===429)backoff=REF_RATE_BACKOFF;
        if(!response.ok)return null;
        const data=await response.json(),sha=data?.object?.sha;
        return data?.ref===FAST_REF&&data.object?.type==='commit'&&typeof sha==='string'&&/^[a-f0-9]{40}$/.test(sha)?sha:null;
      })();
      fastCommit=await Promise.race([request,deadline]);
    }catch{fastCommit=null}
    finally{
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      if(!signal?.aborted)nextRefCheck=now+(fastCommit?REF_INTERVAL:backoff);
      refLookup=null;
    }
    return fastCommit;
  })();
  return refLookup;
}
async function readTimelineSource(source,url,insightsUrl,validate,signal,fetcher,cache){
  const options=fetchOptions(signal,cache),response=await fetcher(url,options);
  if(!response.ok)throw Error('Timeline endpoint unavailable');
  const data=await response.json(),prepared=validate(data);
  // Even the moving-branch fallback cannot attach waits, causes or aliases
  // from a different generation.
  let insights=null;
  try{
    const detail=await fetcher(insightsUrl,options);
    if(detail.ok){const i=await detail.json();if(matchesInsights(i,data))insights=i;}
  }catch{}
  return {source,data,prepared,insights};
}
async function loadTimelineProjection(validate, signal, fetcher=fetch, now=Date.now()){
  const fast=async()=>{
    const commit=await resolveFastCommit(fetcher,signal,now);
    if(commit){
      const base=FAST_ROOT+commit+'/';
      try{return await readTimelineSource('fast',base+'timeline.json',base+'insights.json',validate,signal,fetcher,'default')}
      catch{if(fastCommit===commit)fastCommit=null}
    }
    if(signal?.aborted)throw Error('Timeline request aborted');
    const base=FAST_ROOT+'timeline-live/', minute='?minute='+Math.floor(now/60000);
    return readTimelineSource('fast',base+'timeline.json'+minute,base+'insights.json'+minute,validate,signal,fetcher);
  };
  const settled=await Promise.allSettled([
    fast(),readTimelineSource('hourly',HOURLY_TIMELINE,HOURLY_INSIGHTS,validate,signal,fetcher)
  ]);
  const valid=settled.filter(r=>r.status==='fulfilled').map(r=>r.value);
  if(!valid.length)throw Error('No valid timeline endpoint');
  // Never prefer a later generation with an older journal observation.
  valid.sort((a,b)=>compareTimeline(b.data,a.data)||(a.source==='fast'?-1:1));
  return {...valid[0],fastAvailable:valid.some(x=>x.source==='fast')};
}

function matchesInsights(i,d){
  if(!i||i.version!==(d.bench7Since===undefined?1:2)||Date.parse(i.generatedAt)!==d.end||i.to!==(d.observedThrough??d.start)||!Number.isFinite(i.from)||i.from<d.start||i.from>i.to||typeof i.causesKnown!=='boolean'||!i.runs||typeof i.runs!=='object')return false;
  return ['edges','waits','empty','pipelines'].every(k=>Array.isArray(i[k]))&&i.waits.every(w=>Number.isFinite(w.from)&&Number.isFinite(w.to)&&w.from<=w.to&&w.to<=i.to)&&i.empty.every(e=>Number.isFinite(e.from)&&Number.isFinite(e.to)&&e.from<=e.to&&e.to<=i.to);
}
