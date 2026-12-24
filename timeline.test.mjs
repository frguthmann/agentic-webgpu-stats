import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureFrom, readReply, timelineFrom, union } from './timeline.mjs';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-24T00:00:00Z');
const at = (minute) => T0 + minute * MINUTE;
const run = (role, taken, running, rest) => ({ role, token: `${role}${taken}`, takenAt: at(taken), runningAt: running && at(running), ...rest });

/** A ticket is written, reviewed, waits for François from 20 to 60, then merges. */
function facts() {
  const write = run('write', 0, 1, { ticket: 'T-0001', bench: 1 });
  const rule = run('rule', 10, 12, { pr: 7, bench: 5 });
  const merge = run('merge', 60, null, { pr: 7, bench: 6 });
  const step = (minute, subject, runs = {}) => ({ at: at(minute), subject, runs });
  const reply = (minute, ...lines) => ({ at: at(minute), ...readReply(lines.join('\n')) });
  return {
    steps: [
      step(0, 'take write-T-0001', { 'write-T-0001': write }),
      step(10, 'write-T-0001 done', { 'rule-7-aa': rule }),
      step(15, 'rule-7-aa fail'),
      step(35, 'machine'),
      step(60, 'approve PR #7 guardrails @ aa', { 'merge-7-aa': merge }),
      step(61, 'machine'),
    ],
    replies: [
      reply(20, 'OWNER PR #7: all green; guardrail files: perf/budgets.json', 'IDLE writer: the ready tickets change files that are taken: T-0002 for #7, T-0003 for #7, T-0004 for #8'),
      reply(62, 'IDLE writer: no ready ticket'),
    ],
    pulls: [{ number: 7, title: 'T-0001: One', ticket: 'T-0001', closedAt: at(60.5), mergedAt: at(60.5) }],
    reviews: new Map([[7, [{ at: at(15), role: 'rule', result: 'fail', why: { rules: ['R-MEM-001'] } }]]]),
    stopped: [],
    now: at(70),
  };
}

test('names François when a PR that waits for him holds most of the ready tickets', () => {
  const { data } = timelineFrom(facts());
  assert.deepEqual(data.waits.map(({ pr, kind, from, to, answered }) => [pr, kind, from, to, answered]), [[7, 'approval', at(20), at(60), true]]);
  const held = data.empty.find((e) => e.bench === 1 && e.cause === 'francois');
  assert.deepEqual([held.from, held.to, held.by, held.tickets], [at(20), at(60), ['#7'], 2]);
});

test('accounts for every minute of each bench and of each ticket', () => {
  const { data, summary } = timelineFrom(facts());
  for (const b of summary.periods.all.benches) assert.equal(Math.round(b.activeMin + b.launchMin + b.unknownMin + b.emptyMin), 70, b.bench);
  const [p] = data.pipelines;
  assert.equal(p.work + p.launch + p.francois + p.silent + p.other, p.total);
  assert.deepEqual([p.state, p.francois, p.failedReviews], ['merged', 40 * MINUTE, 1]);
  assert.deepEqual(data.runs.find((r) => r.role === 'rule').why, { rules: ['R-MEM-001'] });
});

test('counts a long silence apart, and as wanted only next to a known stop', () => {
  const quiet = facts();
  quiet.steps = quiet.steps.filter((step) => step.at !== at(35));
  assert.deepEqual(timelineFrom(quiet).summary.silences.map((s) => [s.minutes, s.wanted]), [[45, false]]);
  quiet.stopped = [at(16)];
  assert.equal(timelineFrom(quiet).summary.silences[0].wanted, true);
});

test('without the console the causes are unknown, not invented', () => {
  const { data } = timelineFrom({ ...facts(), replies: [] });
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
