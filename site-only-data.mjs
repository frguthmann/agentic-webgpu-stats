// Validate the previously public data again before copying any file to site/.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validate } from './timeline.mjs';
import { validateObjectives } from './objectives.mjs';
import { validateInsights } from './validate-insights.mjs';

// The previously deployed hourly projection may contain PR titles. Remove only
// those known fields; unexpected fields and non-string values still fail the
// existing validators. Nothing from the staging directory is published before
// every check succeeds.
function redactTitles(rows) {
  let changed = false;
  if (Array.isArray(rows)) for (const row of rows) {
    if (row && typeof row === 'object' && !Array.isArray(row) &&
      Object.hasOwn(row, 'title') && typeof row.title === 'string') {
      row.title = null;
      changed = true;
    }
  }
  return changed;
}

export function verifySnapshot(directory) {
  const read = name => JSON.parse(readFileSync(join(directory, name), 'utf8'));
  const require = (condition, name) => {
    if (!condition) throw Error('Rejected public snapshot: ' + name);
  };
  const timeline = read('timeline.json');
  validate(timeline);
  const insights = read('timeline/insights.json');
  const redactedInsights = redactTitles(insights.pipelines);
  validateInsights(insights, timeline);
  const summary = read('timeline/summary.json');
  const redactedSummary = redactTitles(summary.tickets);
  require(summary.version === 1 && summary.docs === 'llms.txt' &&
    Date.parse(summary.generatedAt) === insights.to &&
    Date.parse(summary.to) === insights.to && Date.parse(summary.from) === insights.from &&
    ['last6h', 'last24h', 'all'].every(k => Array.isArray(summary.periods?.[k]?.benches)) &&
    Array.isArray(summary.openWaits) && Array.isArray(summary.silences) &&
    Array.isArray(summary.tickets) && summary.tickets.every(t => t.title === null),
    'summary generation or shape');
  // These two datasets were published by the successful numbers job, not newly generated.
  // Check their expected public structure before reusing them unchanged.
  const numbers = read('loop.json');
  require(Number.isFinite(Date.parse(numbers.at)) && /^[a-f0-9]{40}$/.test(numbers.main) &&
    Array.isArray(numbers.metrics) && Array.isArray(numbers.days) && numbers.hours,
    'loop statistics shape');
  const roadmap = read('roadmap.json');
  require(Array.isArray(roadmap.phases) && roadmap.phases.every(p =>
    typeof p.title === 'string' && Array.isArray(p.features)), 'roadmap shape');
  if (Object.hasOwn(roadmap, 'objectives')) validateObjectives(roadmap.objectives);
  if (redactedInsights) writeFileSync(join(directory, 'timeline/insights.json'), JSON.stringify(insights) + '\n');
  if (redactedSummary) writeFileSync(join(directory, 'timeline/summary.json'), JSON.stringify(summary) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifySnapshot(process.argv[2]);
  console.log('Previously deployed public snapshot passed validation.');
}
