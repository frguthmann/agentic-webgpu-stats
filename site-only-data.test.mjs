import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { project } from './timeline.mjs';
import { insightsFrom } from './insights.mjs';
import { verifySnapshot } from './site-only-data.mjs';

const root = mkdtempSync(join(tmpdir(), 'site-only-test-'));
try {
  mkdirSync(join(root, 'timeline'));
  const now = 1798000000000;
  const timeline = project([{ at: now - 1000, state: { runs: {} }, subject: '' }], now);
  const { data: insights, summary } = insightsFrom({
    timeline, steps: [], replies: [], pulls: [], reviews: new Map(), stopped: [],
  });
  const put = (path, data) => writeFileSync(join(root, path), JSON.stringify(data));
  put('timeline.json', timeline);
  put('timeline/insights.json', insights);
  put('timeline/summary.json', summary);
  put('loop.json', { at: new Date(now).toISOString(), main: 'a'.repeat(40),
    metrics: [], days: [], hours: {} });
  put('roadmap.json', { phases: [] });
  assert.doesNotThrow(() => verifySnapshot(root));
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
