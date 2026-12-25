'use strict';
// Dedicated sanitized data branch; hourly Pages artifact remains the fallback.
// Cache-bust the fast file by minute (GitHub's raw CDN can cache for several).
const FAST_TIMELINE='https://raw.githubusercontent.com/frguthmann/agentic-webgpu-stats/timeline-live/timeline.json';
const HOURLY_TIMELINE='../timeline.json';
const FAST_INSIGHTS=FAST_TIMELINE.replace('timeline.json','insights.json');
const HOURLY_INSIGHTS='insights.json';
function compareTimeline(a,b){
  return (a.observedThrough??-1)-(b.observedThrough??-1)||a.end-b.end;
}
async function loadTimelineProjection(validate, signal, fetcher=fetch, now=Date.now()){
  const sources=[
    {source:'fast',url:FAST_TIMELINE+'?minute='+Math.floor(now/60000),insightsUrl:FAST_INSIGHTS+'?minute='+Math.floor(now/60000)},
    {source:'hourly',url:HOURLY_TIMELINE,insightsUrl:HOURLY_INSIGHTS}
  ];
  const settled=await Promise.allSettled(sources.map(async ({source,url,insightsUrl})=>{
    const response=await fetcher(url,{cache:'no-store',credentials:'omit',signal});
    if(!response.ok)throw Error('Timeline endpoint unavailable');
    const data=await response.json(),prepared=validate(data);
    // Independent CDN caches can straddle a branch publication. Never attach
    // unrelated aliases, waits or causes to a different generation.
    let insights=null;
    try{
      const detail=await fetcher(insightsUrl,{cache:'no-store',credentials:'omit',signal});
      if(detail.ok){const i=await detail.json();if(matchesInsights(i,data))insights=i;}
    }catch{}
    return {source,data,prepared,insights}
  }));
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
