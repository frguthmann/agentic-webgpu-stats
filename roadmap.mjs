// The roadmap of the engine: its features in the order of the build plan, and how far each one is.
// Reads a full clone of the engine and writes names, counts and check flags only, because this repository is public.
//
//   node roadmap.mjs engine site/loop.json site/roadmap.json
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { objectivesFrom } from './objectives.mjs';

// Features whose first version runs in the engine. No file of the engine says so, and tickets cannot:
// more of them may still come. Add an id here, or set `done` in the feature index of the engine.
const BUILT = ['F-001', 'F-002', 'F-003', 'F-004', 'F-006', 'F-009', 'F-042', 'F-044'];

const idsIn = (text) => text.match(/F-\d{3}/g) ?? [];
const ticketsIn = (text) => text.match(/T-\d{4}/g) ?? [];

/** Every feature of the index and of the later backlog. A later line of the same id is ignored. */
export function featuresFrom(index) {
  const features = new Map();
  for (const line of index.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    const id = cells[1]?.match(/^\[?(F-\d{3})\b/)?.[1];
    if (!id || features.has(id)) continue;
    // The backlog table has no status: its rows are `| id | name | notes |`.
    const status = cells.length > 6 ? cells[4] : 'later';
    if (status !== 'dropped') features.set(id, { id, name: cells[2], status });
  }
  return features;
}

/** The phases, each with the features its opening list names. The batches below that list repeat them. */
export function phasesFrom(plan) {
  const seen = new Set();
  return plan
    .split(/^## /m)
    .filter((section) => /^Phase \d+:/.test(section))
    .map((section) => {
      const title = section.match(/^Phase \d+: (.*)$/m)[1];
      const list = section.split(/^###|^\*\*Milestone/m)[0];
      const ids = [...new Set(idsIn(list))].filter((id) => !seen.has(id));
      for (const id of ids) seen.add(id);
      return { title: title[0].toUpperCase() + title.slice(1), ids };
    });
}

/** Tickets whose merge changed the engine or its tools, not only tests and documents. */
export function ticketsWithCode(log) {
  const found = new Set();
  for (const step of log.split('\0').slice(1)) {
    const [subject, ...paths] = step.split('\n');
    if (!paths.some((path) => /^(src|app|scripts)\//.test(path))) continue;
    const records = paths.filter((path) => /^tasks\/(active|done)\//.test(path)).join(' ');
    for (const ticket of ticketsIn(`${subject} ${records}`)) found.add(ticket);
  }
  return found;
}

export function roadmapFrom({ index, plan, tickets, log, openTitles, built = BUILT }) {
  // Export flags for known entries only. Never copy the private QA notes.
  const passed = new Set([...plan.matchAll(/^<!-- qa-passed (M[1-9]\d*|F-\d{3}) -->$/gm)].map((m) => m[1]));
  const features = featuresFrom(index);
  const withCode = ticketsWithCode(log);
  const open = new Set(openTitles.flatMap(ticketsIn));
  const describe = ({ id, name, status }) => {
    const mine = tickets.filter((ticket) => ticket.features.includes(id));
    const merged = mine.filter((ticket) => ticket.merged);
    const state =
      status === 'done' || built.includes(id)
        ? 'built'
        : merged.some((ticket) => withCode.has(ticket.id))
          ? 'started'
          : merged.length
            ? 'prepared'
            : 'todo';
    return {
      id,
      name,
      state,
      validated: passed.has(id),
      merged: merged.length,
      left: mine.length - merged.length,
      now: mine.some((ticket) => !ticket.merged && open.has(ticket.id)),
    };
  };
  const phases = phasesFrom(plan).map(({ title, ids }, i) => ({
    title,
    number: i + 1,
    validated: passed.has(`M${i + 1}`),
    features: ids.filter((id) => features.has(id)).map((id) => describe(features.get(id))),
  }));
  // An empty phase means that the plan is written another way: better an old roadmap than a wrong one.
  if (!phases.length || phases.some((phase) => !phase.features.length))
    throw new Error('the build plan no longer lists its features as expected');
  const planned = new Set(phases.flatMap((phase) => phase.features.map((feature) => feature.id)));
  const others = [...features.values()].filter((feature) => !planned.has(feature.id));
  const group = (title, list) => ({ title, number: null, features: list.map(describe) });
  return {
    phases: [
      ...phases,
      group('Agreed, no phase yet', others.filter((feature) => feature.status !== 'later')),
      group('Ideas for later', others.filter((feature) => feature.status === 'later')),
    ].filter((phase) => phase.features.length),
  };
}

function main([engine, loop, out]) {
  const read = (path) => readFileSync(`${engine}/${path}`, 'utf8');
  const tickets = ['backlog', 'active', 'done'].flatMap((folder) =>
    readdirSync(`${engine}/tasks/${folder}`)
      .filter((file) => /^T-\d{4}-.*\.md$/.test(file))
      .map((file) => {
        const front = read(`tasks/${folder}/${file}`).split(/^---\s*$/m)[1] ?? '';
        return {
          id: file.slice(0, 6), folder, slug: file.slice(7, -3),
          // A ticket leaves the backlog in its own PR, so on main it is elsewhere only once merged.
          merged: folder !== 'backlog',
          status: front.match(/^status:\s*(\w+)/m)?.[1],
          deps: ticketsIn(front.match(/^depends_on:[^\n]*(?:\n[ \t]+- [^\n]*)*/m)?.[0] ?? ''),
          features: idsIn(read(`tasks/${folder}/${file}`).match(/^spec:.*$/m)?.[0] ?? ''),
        };
      }),
  );
  const log = execFileSync(
    'git',
    ['-C', engine, 'log', '--first-parent', '-m', '--name-only', '--format=%x00%s'],
    { encoding: 'utf8', maxBuffer: 1 << 28 },
  );
  const roadmap = roadmapFrom({
    index: read('docs/spec/FEATURES.md'),
    plan: read('docs/plan/build-plan.md'),
    tickets,
    log,
    openTitles: JSON.parse(readFileSync(loop, 'utf8')).waiting.map((pr) => pr.title),
  });
  const git = (...args) => execFileSync('git', ['-C', engine, ...args], {
    encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  try {
    let journal = null, journalAt = null;
    try {
      journal = JSON.parse(git('show', 'refs/remotes/origin/agent-loop:loop-state.json'));
      journalAt = new Date(git('log', '-1', '--format=%cI', 'refs/remotes/origin/agent-loop')).toISOString();
    } catch { /* Missing journal leaves unmerged objectives unknown. */ }
    const order = ['active', 'backlog', 'done'];
    roadmap.objectives = objectivesFrom({
      queue: JSON.parse(git('show', 'HEAD:scripts/orchestrator/outcomes.json')),
      tickets: [...tickets].sort((a, b) => order.indexOf(a.folder) - order.indexOf(b.folder)),
      log, journal, journalAt, main: git('rev-parse', 'HEAD'), observedAt: new Date().toISOString(),
    });
  } catch {
    // Preserve the existing feature roadmap, but do not publish unreliable objective data.
    console.warn('Engine objective projection unavailable or rejected.');
  }
  writeFileSync(out, `${JSON.stringify(roadmap)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
