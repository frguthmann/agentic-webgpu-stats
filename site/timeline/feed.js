'use strict';
// Dedicated sanitized data branch; hourly Pages artifact remains the fallback.
// Cache-bust the fast file by minute (GitHub's raw CDN can cache for several).
const FAST_TIMELINE='https://raw.githubusercontent.com/frguthmann/agentic-webgpu-stats/timeline-live/timeline.json';
const HOURLY_TIMELINE='../timeline.json';
function compareTimeline(a,b){
  return (a.observedThrough??-1)-(b.observedThrough??-1)||a.end-b.end;
}
async function loadTimelineProjection(validate, signal, fetcher=fetch, now=Date.now()){
  const sources=[
    {source:'fast',url:FAST_TIMELINE+'?minute='+Math.floor(now/60000)},
    {source:'hourly',url:HOURLY_TIMELINE}
  ];
  const settled=await Promise.allSettled(sources.map(async ({source,url})=>{
    const response=await fetcher(url,{cache:'no-store',credentials:'omit',signal});
    if(!response.ok)throw Error('Timeline endpoint unavailable');
    const data=await response.json(),prepared=validate(data);
    return {source,data,prepared}
  }));
  const valid=settled.filter(r=>r.status==='fulfilled').map(r=>r.value);
  if(!valid.length)throw Error('No valid timeline endpoint');
  // Never prefer a later generation with an older journal observation.
  valid.sort((a,b)=>compareTimeline(b.data,a.data)||(a.source==='fast'?-1:1));
  return {...valid[0],fastAvailable:valid.some(x=>x.source==='fast')};
}
