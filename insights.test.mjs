import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { validateInsights } from './validate-insights.mjs';
import { failureFrom, insightsFrom, readReply, union } from './insights.mjs';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-24T00:00:00Z');
const at = (minute) => T0 + minute * MINUTE;
const run = (role, bench, taken, running, end, result) => ({ id: role, key: role, role, bench, pipeline: 'P1', takenAt: at(taken), runningAt: at(running), end: at(end), result });

/** A ticket is written, reviewed, waits for François from 20 to 60, then merges. */
function facts() {
  const timeline = {
    ...{ start: at(0), end: at(72), observedThrough: at(70), edges: [], unknown: [] },
    runs: [run('write', 1, 0, 1, 10, 'done'), run('rule', 5, 10, 12, 15, 'failed'), run('merge', 6, 60, 60, 61, 'merged')],
    pipelines: [{ alias: 'P1', pr: 7, ticket: 'T-0001' }],
  };
  const step = (minute, subject) => ({ at: at(minute), subject });
  const reply = (minute, ...lines) => ({ at: at(minute), ...readReply(lines.join('\n')) });
  return {
    timeline,
    steps: [
      step(0, 'take write-T-0001'),
      step(10, 'write-T-0001 done'),
      step(15, 'rule-7-aa fail'),
      step(35, 'machine'),
      step(60, 'approve PR #7 guardrails @ aa'),
      step(61, 'machine'),
    ],
    replies: [
      reply(20, 'OWNER PR #7: all green; guardrail files: perf/budgets.json', 'IDLE writer: the ready tickets change files that are taken: T-0002 for #7, T-0003 for #7, T-0004 for #8'),
      reply(62, 'IDLE writer: no ready ticket'),
    ],
    pulls: [{ number: 7, title: 'T-0001: One', ticket: 'T-0001', closedAt: at(60.5), mergedAt: at(60.5) }],
    reviews: new Map([[7, [{ at: at(15), role: 'rule', result: 'fail', why: { rules: ['R-MEM-001'] } }]]]),
    stopped: [],
  };
}

test('names François when a PR that waits for him holds most of the ready tickets', () => {
  const { data } = insightsFrom(facts());
  assert.deepEqual(data.waits.map(({ pr, kind, from, to, answered }) => [pr, kind, from, to, answered]), [[7, 'approval', at(20), at(60), true]]);
  const held = data.empty.find((e) => e.bench === 1 && e.cause === 'francois');
  assert.deepEqual([held.from, held.to, held.by, held.tickets], [at(20), at(60), ['#7'], 2]);
});

test('accounts for every minute of each bench and of each ticket', () => {
  const { data, summary } = insightsFrom(facts());
  for (const b of summary.periods.all.benches) assert.equal(Math.round(b.activeMin + b.launchMin + b.unknownMin + b.emptyMin), 70, b.bench);
  const [p] = data.pipelines;
  assert.equal(p.work + p.launch + p.francois + p.silent + p.other, p.total);
  assert.deepEqual([p.state, p.francois, p.failedReviews], ['merged', 40 * MINUTE, 1]);
  assert.deepEqual(data.runs.rule.why, { rules: ['R-MEM-001'] });
});

test('counts a long silence apart, and as wanted only next to a known stop', () => {
  const quiet = facts();
  quiet.steps = quiet.steps.filter((step) => step.at !== at(35));
  assert.deepEqual(insightsFrom(quiet).summary.silences.map((s) => [s.minutes, s.wanted]), [[45, false]]);
  quiet.stopped = [at(16)];
  assert.equal(insightsFrom(quiet).summary.silences[0].wanted, true);
});

test('without the console the causes are unknown, not invented', () => {
  const { data } = insightsFrom({ ...facts(), replies: [] });
  assert.equal(data.causesKnown, false);
  assert.deepEqual([...new Set(data.empty.map((e) => e.cause))], ['unknown']);
});

test('reads rule ids as reviewers write them, and leaves out the ones that pass', () => {
  const rules = (...lines) => failureFrom('rule', ['LOOP rule FAIL @ aa', ...lines].join('\n')).rules;
  assert.deepEqual(rules('R-PERF-001 FAIL, `a.ts:1`: x', 'R-READ-001/002 PASS: y'), ['R-PERF-001']);
  assert.deepEqual(rules('FAIL R-MEM-004 src/a.ts: x', 'PASS R-DOD-002/003: y'), ['R-MEM-004']);
  assert.deepEqual(rules('R-MEM-004 — src/a.ts creates copies'), ['R-MEM-004']);
  assert.deepEqual(rules('R-READ-001/004 FAIL: x'), ['R-READ-001', 'R-READ-004']);
});

test('counts overlapping periods once', () => assert.equal(union([[0, 10], [5, 12], [20, 21]]), 13));

test('totals leave out the gaps of the journal', () => {
  const gap = facts();
  gap.timeline.unknown = [{ bench: 1, start: at(5), end: at(8) }];
  const { data, summary } = insightsFrom(gap);
  assert.equal(summary.periods.all.benches[0].unknownMin, 3);
  assert.equal(data.pipelines[0].silent, 3 * MINUTE);
});

test('counts only the time that an agent gave as work, and the rest of its place as waiting', () => {
  const exact = facts();
  Object.assign(exact.timeline.runs[0], { began: at(2), ended: at(7) });
  const { data, summary } = insightsFrom(exact), [first] = summary.periods.all.benches, [p] = data.pipelines, [before] = insightsFrom(facts()).data.pipelines;
  assert.deepEqual([first.activeMin, first.launchMin, first.emptyMin], [5, 5, 60]);
  assert.equal(before.work - p.work, 5 * MINUTE);
  assert.equal(before.launch - p.launch, 0);
  assert.equal(first.activeUpperBoundMin,0);
  assert.equal(before.workUpperBound - p.workUpperBound,10 * MINUTE);
  assert.equal(p.work + p.launch + p.francois + p.silent + p.other, p.total);
});

test('third implementer and gate have separate insights, with no invented pre-trial empty causes', () => {
  const f=facts();
  f.timeline.bench7Since=at(10);
  f.timeline.runs.push(run('fix',7,10,12,15,'done'),run('gate',undefined,10,12,15,'passed'));
  const {data,summary}=insightsFrom(f);
  assert.equal(data.version,2);
  assert.equal(data.empty.some(e=>e.bench===7&&e.from<at(10)),false);
  assert.equal(data.empty.some(e=>e.bench===8&&e.from<at(10)),true);
  assert.equal(summary.periods.all.benches[6].bench,'implementer 3');
  assert.equal(summary.periods.all.benches[6].activeMin,5);
  assert.equal(summary.periods.all.benches[6].activeUpperBoundMin,5);
  assert.equal(summary.periods.all.benches[7].bench,'gate');
  assert.equal(summary.periods.all.benches[7].activeMin,3);
  assert.equal(insightsFrom(facts()).data.version,1);
});

test('late API facts cannot extend or close waits after the journal cutoff', () => {
  const f=facts();
  f.timeline.observedThrough=at(50);
  f.timeline.runs=f.timeline.runs.filter(r=>r.end<=at(50));
  f.replies.push({at:at(75),waits:[],idle:{}});
  const {data}=insightsFrom(f);
  assert.equal(data.to,at(50));
  assert.deepEqual(data.waits.map(w=>[w.from,w.to,w.answered,w.open]),[[at(20),at(50),undefined,true]]);
  assert.equal(data.pipelines[0].state,'open');
  assert.equal(data.pipelines[0].end,at(50));
});

test('real projection validates and rejects arbitrary text or inconsistent cutoff',()=>{
 const f=facts(),{data}=insightsFrom(f);
 for(const p of data.pipelines)p.title=null;
 assert.equal(validateInsights(data,f.timeline),data);
 assert.throws(()=>validateInsights({...data,to:data.to+1},f.timeline),/Rejected public insights/);
 assert.throws(()=>validateInsights({...data,pipelines:data.pipelines.map(p=>({...p,title:'private text'}))},f.timeline),/Rejected public insights/);
 assert.throws(()=>validateInsights({...data,private:'forbidden'},f.timeline),/Rejected public insights/);
});

test('counts two agents on one bench once, and never calls that bench empty', () => {
  const two = facts();
  two.timeline.runs.push({ ...run('fix', 1, 2, 4, 6, 'done'), id: 'fix', key: 'fix' });
  const { data, summary } = insightsFrom(two);
  const [first] = summary.periods.all.benches;
  assert.equal(first.activeMin, 10);
  assert.equal(first.activeUpperBoundMin, 10);
  assert.equal(first.launchMin, 0);
  assert.equal(first.activeMin + first.launchMin + first.unknownMin + first.emptyMin, 70);
  assert.equal(data.empty.some((e) => e.bench === 1 && e.from < at(10)), false);
});

test('reads a request for his authorization as a wait', () => {
  const { waits } = readReply('OWNER PR #8: fix-8-aa blocked: Owner authorization required for one full gate retry.');
  assert.deepEqual(waits, [{ pr: 8, kind: 'approval' }]);
});

test('retains witnessed work across journal gaps, distinguishing observed lifecycle bounds', () => {
  const f=facts();
  f.pulls=[]; f.replies=[]; f.reviews=new Map();
  f.timeline.runs=[
    {...run('write',1,0,3,20,'done'),began:at(1),ended:at(19)},
    {...run('spec',4,20,22,30,'passed'),observedStart:at(21),observedEnd:at(29)},
    run('gate',undefined,30,31,45,'passed'),
  ];
  f.timeline.unknown=[
    {bench:1,start:at(2),end:at(18)},
    {bench:4,start:at(23),end:at(27)},
    {bench:7,start:at(31),end:at(44)},
  ];
  const {data,summary}=insightsFrom(f), bs=summary.periods.all.benches;
  assert.deepEqual([bs[0].activeMin,bs[0].activeUpperBoundMin,bs[0].unknownMin],[18,0,0]);
  assert.deepEqual([bs[3].activeMin,bs[3].activeUpperBoundMin,bs[3].unknownMin],[8,8,0]);
  assert.deepEqual([bs[6].activeMin,bs[6].activeUpperBoundMin,bs[6].unknownMin],[14,0,0]);
  const [p]=data.pipelines,[ticket]=summary.tickets;
  assert.deepEqual([p.work,p.workUpperBound,p.silent,p.launch,p.other],
    [40*MINUTE,8*MINUTE,0,MINUTE,4*MINUTE]);
  assert.deepEqual([ticket.workMin,ticket.workUpperBoundMin,ticket.silentMin],[40,8,0]);
  assert.equal(p.work+p.launch+p.francois+p.silent+p.other,p.total);
  assert.equal(validateInsights(data,f.timeline),data);
  // New bound is a subset and only a number: older feeds without it still validate.
  assert.throws(()=>validateInsights({...data,pipelines:[{...p,workUpperBound:p.work+1}]},f.timeline),/Rejected public insights/);
  assert.throws(()=>validateInsights({...data,pipelines:[{...p,workUpperBound:'private'}]},f.timeline),/Rejected public insights/);
  const old={...p};delete old.workUpperBound;
  assert.equal(validateInsights({...data,pipelines:[old]},f.timeline).pipelines[0].workUpperBound,undefined);
});

test('one proven activity does not establish a second agent or manufacture exact legacy times', () => {
  const f=facts();f.pulls=[];f.replies=[];f.reviews=new Map();
  f.timeline.runs=[
    {...run('write',1,0,3,10,'done'),began:at(2),ended:at(8)},
    run('fix',1,0,5,10,'done'),
    {...run('planner',3,0,0,10,'ended'),runningAt:undefined},
    {...run('spec',4,10,12,20,'ended'),observedStart:undefined,observedEnd:undefined},
  ];
  f.timeline.unknown=[{bench:1,start:at(1),end:at(9)},{bench:4,start:at(12),end:at(19)}];
  const {data,summary}=insightsFrom(f);const bs=summary.periods.all.benches;
  assert.deepEqual([bs[0].activeMin,bs[0].activeUpperBoundMin,bs[0].unknownMin],[8,2,2]);
  assert.deepEqual([bs[2].activeMin,bs[2].launchMin],[0,10]);
  assert.deepEqual([bs[3].activeMin,bs[3].activeUpperBoundMin,bs[3].unknownMin],[3,3,7]);
  const [p]=data.pipelines;
  assert.equal(p.work+p.launch+p.francois+p.silent+p.other,p.total);
  assert.equal(p.workUpperBound,5*MINUTE);
});

test('ticket table labels bounded and legacy estimates without presenting them as exact work', () => {
  const el=(_tag,text='')=>({textContent:text,children:[],style:{},append(...nodes){this.children.push(...nodes)},replaceChildren(){this.children=[]},addEventListener(){}});
  const ids={tickets:el('tbody'),more:el('button')};
  const ctx={el,$:id=>ids[id],T:en=>en,dur:ms=>ms/MINUTE+' min',start:at(0),end:at(10),pipeline:null,
    TASK_COLORS:{machine:'#aaa'},COL:{w:'#bbb',e:'#ccc'},UNKNOWN_FILL:'#ddd'};
  runInNewContext(readFileSync(new URL('./site/timeline/insights.js',import.meta.url),'utf8'),ctx);
  const p={pipeline:'P1',ticket:'T-0001',pr:7,start:at(0),end:at(10),state:'open',total:10*MINUTE,
    work:7*MINUTE,launch:0,francois:0,silent:0,other:3*MINUTE,fixes:0,failedReviews:0,failedGates:0};
  ctx.data={version:2,pipelines:[p,{...p,workUpperBound:2*MINUTE},{...p,workUpperBound:0}]};
  runInNewContext('setInsights(data);showTickets()',ctx);
  const cells=ids.tickets.children.map(tr=>tr.children[4]);
  assert.deepEqual(cells.map(c=>c.textContent),['≈ 7 min','≤ 7 min','7 min']);
  assert.match(cells[1].title,/2 min/);
});


test('rolling window keeps late journal reservations but excludes a pipeline already closed before its start', () => {
  for (const merged of [true, false]) {
    const f = facts();
    // Public timeline clips the surviving journal reservation to its rolling cutoff.
    // GitHub already recorded the authoritative terminal time before that cutoff.
    f.timeline.start = at(60.75);
    f.timeline.runs = [
      { ...f.timeline.runs.at(-1), takenAt: f.timeline.start, runningAt: f.timeline.start },
      { ...run('write', 1, 62, 63, 66, 'done'), id: 'later', key: 'later', pipeline: 'P2' },
    ];
    f.timeline.pipelines.push({ alias: 'P2', pr: 8, ticket: 'T-0002' });
    f.pulls[0].mergedAt = merged ? at(60.5) : null;
    f.pulls.push({ number: 8, title: null, ticket: 'T-0002', closedAt: null, mergedAt: null });
    f.replies = [];
    const { data, summary } = insightsFrom(f);
    for (const p of data.pipelines) p.title = null;
    assert.equal(validateInsights(data, f.timeline), data);
    assert.deepEqual(data.pipelines.map(p => p.pr), [8]);
    assert.deepEqual(summary.tickets.map(p => p.pr), [8]);
    assert.equal(summary.periods.all.merged, 0);
    assert.equal(f.timeline.runs[0].pipeline, 'P1');
    assert.equal(f.timeline.runs[0].end, at(61));
  }
});

