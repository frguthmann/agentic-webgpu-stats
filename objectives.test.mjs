import assert from 'node:assert/strict';
import { objectivesFrom, validateObjectives } from './objectives.mjs';

const objective = (slug, milestone = 'M3') => ({ slug, milestone, goal: 'PRIVATE goal. Never export.' });
const ticket = (id, slug, folder = 'backlog', status = 'todo', deps = []) => ({ id, slug, folder, status, deps });
const at = '2026-12-30T15:00:00Z';
const base = {
  queue: [
    { ticket: 'T-0504', goal: 'PRIVATE' },
    objective('open-local-skinned-visibility'),
    objective('admit-large-resident-root-model'),
    objective('bake-npot-base-color-mips', 'M4'),
    objective('link-production-overlay-wesl', 'M5'),
    objective('brand-new-private-goal', 'M5'),
    objective('generate-live-panel-shader-layout', 'M5'),
    objective('sample-resident-virtual-texture-pages', 'M4'),
    objective('resolve-punctual-light-store', 'M4'),
  ],
  tickets: [
    ticket('T-0504', 'classified', 'done', 'done'),
    ticket('T-0505', 'open-local-skinned-visibility', 'backlog', 'todo', ['T-0506']),
    ticket('T-0506', 'precondition'),
    ticket('T-0507', 'admit-large-resident-root-model', 'active', 'qa'),
    ticket('T-0508', 'bake-npot-base-color-mips'),
    ticket('T-0509', 'link-production-overlay-wesl'),
    ticket('T-0510', 'sample-resident-virtual-texture-pages'),
    ticket('T-0511', 'sample-resident-virtual-texture-pages'),
    ticket('T-0512', 'resolve-punctual-light-store', 'backlog', 'todo', ['T-0513']),
  ],
  log: '\0Fake title T-0507 (#24)\nsrc/model.js\0Real landing (#123)\nsrc/model.ts\ntasks/done/T-0504-classified.md\0Documentation only (#125)\ntasks/active/T-0507-admit-large-resident-root-model.md',
  journal: {
    runs: {
      a: { role: 'gate', branch: 'task/T-0506-precondition', pr: 124, runningAt: 1, prompt: 'PRIVATE' },
      b: { role: 'write', ticket: 'T-0508', runningAt: 1 },
      c: { role: 'planner', runningAt: 1, briefs: [{ slug: 'brand-new-private-goal', goal: 'PRIVATE' }] },
      d: { role: 'gate', branch: 'unrelated/T-0509-fake', pr: 125, runningAt: 1 },
    },
    blocked: {
      'write-T-0509': { until: Date.parse(at) - 1, reason: 'PRIVATE' },
    },
    questions: { one: { text: 'PRIVATE' } },
    plannerQuestions: { one: 'generate-live-panel-shader-layout' },
  },
  observedAt: at, journalAt: at, main: 'a'.repeat(40),
};
const report = objectivesFrom(base);
assert.deepEqual(report.entries.map(e => e.status), ['delivered', 'active', 'unknown', 'active', 'pending', 'active', 'blocked', 'unknown', 'unknown']);
assert.deepEqual([report.entries[0].ticket, report.entries[0].pr], ['T-0504', 123]);
assert.deepEqual([report.entries[1].relatedTicket, report.entries[1].pr], ['T-0506', 124]);
assert.equal(report.entries[5].title, 'New engine objective');
assert.equal(report.entries[4].pr, null);
assert.ok(!/PRIVATE|brand-new-private-goal|prompt|reason/.test(JSON.stringify(report)));
assert.throws(() => validateObjectives({ ...report, rawJournal: 'PRIVATE' }));
assert.throws(() => validateObjectives({ ...report, entries: [{...report.entries[0], title: 'PRIVATE'}] }));
assert.throws(() => validateObjectives({ ...report, entries: [{...report.entries[0], url: 'https://private.example'}] }));
assert.throws(() => objectivesFrom({...base, queue: [base.queue[0], base.queue[0]]}));
assert.throws(() => objectivesFrom({...base, queue: [{slug: 'x', goal: 'x', milestone: 'M6'}]}));
const absent = objectivesFrom({...base, journal: null});
assert.equal(absent.journalAt, null);
assert.equal(absent.entries[0].status, 'delivered');
assert.ok(absent.entries.slice(1).every(e => e.status === 'unknown'));
const blocked = structuredClone(base);
blocked.journal.blocked['write-T-0506'] = { until: Date.parse(at) + 60000, reason: 'PRIVATE' };
const held = objectivesFrom(blocked).entries[1];
assert.equal(held.status, 'blocked');
assert.equal(held.relatedTicket, 'T-0506');
assert.equal(objectivesFrom({...base, queue: [objective('constructor')]}).entries[0].title, 'New engine objective');
console.log('Engine objective projection: exact landing, journal, dependency, unknown and privacy assertions passed.');

// Proposed owner-reviewed queue expansion has ignored prose longer than the old importer
// limit. Exercise its exact public slugs and lengths using deliberately private synthetic text.
const expanded = [
  ['resolve-untextured-directional-pbr', 'M4', 543, 'Resolve directional PBR lighting'],
  ['activate-panel-pipeline-table', 'M5', 551, 'Activate the panel pipeline table'],
  ['resolve-punctual-light-store', 'M4', 541, 'Resolve punctual lights'],
  ['bake-joint-normal-roughness-mips', 'M4', 549, 'Bake joint normal and roughness mips'],
  ['show-normal-mapped-pbr-surface', 'M4', 488, 'Shade a normal-mapped surface'],
  ['filter-runtime-geometric-specular-aa', 'M4', 552, 'Filter geometric specular aliasing at runtime'],
  ['stream-texture-pages-from-real-feedback', 'M4', 506, 'Stream texture pages from feedback'],
  ['render-authored-alpha-mask-visibility', 'M4', 499, 'Render authored alpha mask visibility'],
];
const future = objectivesFrom({
  ...base, queue: expanded.map(([slug, milestone, length]) => ({
    slug, milestone, goal: 'PRIVATE'.padEnd(length, 'x'),
  })), tickets: [],
});
assert.deepEqual(future.entries.map(e => e.title), expanded.map(x => x[3]));
assert.deepEqual(future.entries.map(e => e.milestone), expanded.map(x => x[1]));
assert.ok(future.entries.every(e => e.status === 'pending'));
assert.ok(!JSON.stringify(future).includes('PRIVATE'));
// The allowlist does not itself publish entries: no queue member, no objective.
assert.equal(objectivesFrom({...base, queue: []}).entries.length, 0);
