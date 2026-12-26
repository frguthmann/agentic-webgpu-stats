import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  assert.equal(before.work - p.work, 4 * MINUTE);
  assert.equal(before.launch - p.launch, 1 * MINUTE);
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
  assert.equal(summary.periods.all.benches[6].activeMin,3);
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
  assert.equal(first.activeMin, 9);
  assert.equal(first.launchMin, 1);
  assert.equal(first.activeMin + first.launchMin + first.unknownMin + first.emptyMin, 70);
  assert.equal(data.empty.some((e) => e.bench === 1 && e.from < at(10)), false);
});

test('reads a request for his authorization as a wait', () => {
  const { waits } = readReply('OWNER PR #8: fix-8-aa blocked: Owner authorization required for one full gate retry.');
  assert.deepEqual(waits, [{ pr: 8, kind: 'approval' }]);
});
