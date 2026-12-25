import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { project } from './timeline.mjs';
import { insightsFrom } from './insights.mjs';
import { verifySnapshot } from './site-only-data.mjs';

const root = mkdtempSync(join(tmpdir(), 'site-only-test-'));
try {
  mkdirSync(join(root, 'timeline'));
  const now = 1798000000000;
  const timeline = project([
    { at: now - 3000, state: { runs: {} }, subject: '' },
    { at: now - 2000, state: { runs: { a: {
      role: 'spec', pr: 42, takenAt: now - 2000, bench: 4, head: 'private-head',
    } } }, subject: 'take a' },
    { at: now - 1000, state: { runs: {} }, subject: 'a pass' },
  ], now);
  const { data: insights, summary } = insightsFrom({
    timeline, steps: [], replies: [], pulls: [], reviews: new Map(), stopped: [],
  });
  const put = (path, data) => writeFileSync(join(root, path), JSON.stringify(data));
  const read = path => JSON.parse(readFileSync(join(root, path), 'utf8'));
  assert.ok(insights.pipelines.length && summary.tickets.length);
  for (const row of [...insights.pipelines, ...summary.tickets]) row.title = null;
  put('timeline.json', timeline);
  put('timeline/insights.json', insights);
  put('timeline/summary.json', summary);
  put('loop.json', { at: new Date(now).toISOString(), main: 'a'.repeat(40),
    metrics: [], days: [], hours: {} });
  put('roadmap.json', { phases: [] });
  assert.doesNotThrow(() => verifySnapshot(root));
  const legacyInsights = structuredClone(insights), legacySummary = structuredClone(summary);
  legacyInsights.pipelines[0].title = 'prior published PR title';
  legacySummary.tickets[0].title = 'prior published PR title';
  put('timeline/insights.json', legacyInsights);
  put('timeline/summary.json', legacySummary);
  assert.doesNotThrow(() => verifySnapshot(root));
  assert.deepEqual(read('timeline/insights.json'), insights);
  assert.deepEqual(read('timeline/summary.json'), summary);
  const malformed = structuredClone(legacyInsights);
  malformed.pipelines[0].unexpected = 'private';
  put('timeline/insights.json', malformed);
  put('timeline/summary.json', legacySummary);
  assert.throws(() => verifySnapshot(root), /public insights/);
  assert.deepEqual(read('timeline/insights.json'), malformed, 'failed validation never writes');
  assert.deepEqual(read('timeline/summary.json'), legacySummary);
  put('timeline/insights.json', insights);
  const badTitle = structuredClone(summary);
  badTitle.tickets[0].title = 123;
  put('timeline/summary.json', badTitle);
  assert.throws(() => verifySnapshot(root), /summary generation/);
  assert.deepEqual(read('timeline/summary.json'), badTitle);
  put('timeline/summary.json', summary);
  put('timeline.json', { ...timeline, private: 'forbidden' });
  assert.throws(() => verifySnapshot(root), /public timeline/);
  put('timeline.json', timeline);
  put('timeline/insights.json', { ...insights, generatedAt: null });
  assert.throws(() => verifySnapshot(root), /public insights/);
  put('timeline/insights.json', insights);
  put('timeline/summary.json', { ...summary, to: new Date(now + 1000).toISOString() });
  assert.throws(() => verifySnapshot(root), /summary generation/);
  put('timeline/summary.json', summary);
  put('loop.json', { at: 'invalid' });
  assert.throws(() => verifySnapshot(root), /loop statistics shape/);
  console.log('Site-only snapshot validation fixtures passed.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
