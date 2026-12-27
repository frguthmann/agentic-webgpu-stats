import assert from 'node:assert/strict';
import { roadmapFrom } from './roadmap.mjs';

const build = (notes) => roadmapFrom({
  index: '| F-007 | Instances | a | agreed | b | c |\n| F-010 | Animation | a | agreed | b | c |',
  plan: '## Phase 1: sample\nF-007 F-010\n**Milestone 1 scene:** example\n' + notes,
  log: '\0T-0001 example\nsrc/model.ts',
  tickets: [
    { id: 'T-0001', features: ['F-007'], merged: true },
    { id: 'T-0002', features: ['F-007'], merged: false },
  ],
  openTitles: ['T-0002'],
}).phases[0];

const feature = build('private notes\n<!-- qa-passed F-007 -->');
assert.equal(feature.validated, false);
assert.equal(feature.features[0].validated, true);
assert.equal(feature.features[0].state, 'started');
assert.equal(feature.features[0].left, 1);
assert.equal(feature.features[0].now, true);
assert.equal(feature.features[1].validated, false);
assert.equal(JSON.stringify(feature).includes('private notes'), false);
const phase = build('<!-- qa-passed M1 -->\ntext <!-- qa-passed F-007 -->');
assert.equal(phase.validated, true);
assert.ok(phase.features.every((f) => !f.validated));
assert.equal(build('').validated, false);
