export function validateInsights(data, timeline) {
  function ok(value) { if (!value) throw Error('Rejected public insights schema or cutoff'); }
  const fields=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>ks.includes(k));
  const n=v=>Number.isSafeInteger(v)&&v>=0;
  const pr=v=>n(v)&&v>0;
  const ticket=v=>typeof v==='string'&&/^T-\d{4}$/.test(v);
  const known=new Set(timeline.pipelines.map(p=>p.alias));
  const runs=new Set(timeline.runs.map(r=>r.key));
  const range=(v)=>n(v.from)&&n(v.to)&&v.from<=v.to&&v.to<=data.to;
  ok(fields(data,['version','generatedAt','causesKnown','from','to','runs','edges','waits','empty','silences','pipelines']));
  ok(data.version===(timeline.bench7Since===undefined?1:2)&&Date.parse(data.generatedAt)===timeline.end&&data.to===(timeline.observedThrough??timeline.start));
  ok(typeof data.causesKnown==='boolean'&&range(data)&&data.from>=timeline.start);
  ok(data.runs&&typeof data.runs==='object'&&!Array.isArray(data.runs));
  for (const [key,v] of Object.entries(data.runs)) {
    ok(runs.has(key)&&fields(v,['why','answer'])&&(v.answer===undefined||v.answer==='blocked'));
    if(v.why!==undefined){const why=v.why;ok(fields(why,['rules','unmet','step'])&&Object.keys(why).length===1);
      ok(Array.isArray(why.rules)?why.rules.every(x=>typeof x==='string'&&/^R-[A-Z]+-\d{3}$/.test(x)):n(why.unmet)||['tests','types','budgets','other'].includes(why.step));}
  }
  for(const key of ['edges','waits','empty','silences','pipelines'])ok(Array.isArray(data[key]));
  const waits=new Set();
  for(const w of data.waits){ok(fields(w,['key','pipeline','pr','kind','from','to','answered','open'])&&typeof w.key==='string'&&/^W\d+$/.test(w.key)&&!waits.has(w.key));
    ok((w.pipeline===null||known.has(w.pipeline))&&pr(w.pr)&&['approval','check','stuck'].includes(w.kind)&&range(w)&&(w.answered===undefined||w.answered===true)&&(w.open===undefined||w.open===true));waits.add(w.key);}
  for(const v of data.edges)ok(fields(v,['from','wait','to','kind'])&&(v.wait!==undefined?waits.has(v.wait)&&v.from===undefined:runs.has(v.from))&&runs.has(v.to)&&['publish_to_review','review_to_fix','gate_to_fix','approval_to_run'].includes(v.kind));
  for(const v of data.empty)ok(fields(v,['bench','from','to','cause','by','tickets'])&&n(v.bench)&&v.bench>=1&&v.bench<=(data.version===2?8:7)&&range(v)&&['francois','files','limit','turn','stock','nothing','stopped','silent','unknown'].includes(v.cause)&&(v.by===undefined||Array.isArray(v.by)&&v.by.every(x=>ticket(x)||typeof x==='string'&&/^#\d+$/.test(x)))&&(v.tickets===undefined||n(v.tickets)));
  for(const v of data.silences)ok(fields(v,['from','to','wanted'])&&range(v)&&typeof v.wanted==='boolean');
  for(const v of data.pipelines)ok(fields(v,['pipeline','name','pr','ticket','title','state','start','end','total','work','workUpperBound','launch','francois','silent','other','sentBack','fixes','failedReviews','failedGates'])&&known.has(v.pipeline)&&(v.pr===null||pr(v.pr))&&(v.ticket===null||ticket(v.ticket))&&v.name===(v.ticket??'#'+v.pr)&&v.title===null&&['merged','closed','open','no PR'].includes(v.state)&&n(v.start)&&n(v.end)&&v.end<=data.to&&v.start<=v.end&&(v.workUpperBound===undefined||n(v.workUpperBound)&&v.workUpperBound<=v.work)&&['total','work','launch','francois','silent','other','sentBack','fixes','failedReviews','failedGates'].every(k=>n(v[k])));
  return data;
}
