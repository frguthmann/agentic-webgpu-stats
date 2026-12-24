// The timeline of the loop: who worked when, on which PR, and why a bench was empty.
// Reads a full clone of the engine, its PRs and the loop's console. This repository is public, so
// only names, numbers, times and fixed categories are written: never the text of a review or a reason.
//
//   node timeline.mjs engine site/timeline
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO = 'frguthmann/agentic_webgpu';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WINDOW = 48 * HOUR;
// The loop writes at least every 30 minutes while it is alive, even when it has nothing to do.
const SILENCE = 45 * MINUTE;
const BENCHES = { write: [1, 2], fix: [1, 2], planner: [3], spec: [4], rule: [5], merge: [6], gate: [7] };
const NAMES = ['implementer 1', 'implementer 2', 'planner', 'spec review', 'rule review', 'merge', 'gate'];
const RESULTS = { pass: 'passed', fail: 'failed', done: 'done', blocked: 'blocked', lost: 'lost' };

const sum = (values) => values.reduce((total, value) => total + value, 0);
const second = (ms) => Math.round(ms / 1000) * 1000;
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString().replace('.000Z', 'Z'));
const minutes = (ms) => Math.round(ms / 6000) / 10;
const overlap = (from, to, a, b) => Math.max(0, Math.min(to, b) - Math.max(from, a));

/** Total length of some periods, where two that overlap count once. */
export function union(periods) {
  let total = 0;
  let until = -Infinity;
  for (const [from, to] of periods.toSorted((a, b) => a[0] - b[0])) {
    total += Math.max(0, to - Math.max(from, until));
    until = Math.max(until, to);
  }
  return total;
}

/**
 * The runs, from the state after each step of the journal: a run lasts while the state lists it.
 * A merge has no last step, so it ends when GitHub says that the PR merged.
 */
export function runsFrom(steps, pulls, now) {
  const open = new Map();
  const runs = [];
  const close = (run, at, subject) => {
    const [id, word] = subject.split(' ');
    const mergedAt = pulls.get(run.pr)?.mergedAt;
    run.end = run.role === 'merge' && mergedAt > run.takenAt ? Math.min(at, mergedAt) : at;
    run.result = (id === run.id && RESULTS[word]) || 'ended';
    if (run.role === 'merge' && mergedAt) run.result = 'merged';
    open.delete(run.id);
  };
  for (const { at, subject, runs: listed } of steps) {
    for (const run of [...open.values()])
      if (listed[run.id]?.token !== run.token) close(run, at, subject);
    for (const [id, raw] of Object.entries(listed)) {
      if (!BENCHES[raw.role]) continue;
      if (!open.has(id)) {
        const taken = new Set([...open.values()].map((run) => run.bench));
        const seats = BENCHES[raw.role];
        const members = raw.members?.map((member) => member.pr);
        const run = {
          ...{ id, role: raw.role, token: raw.token, takenAt: second(raw.takenAt), head: raw.head },
          bench: raw.role === 'gate' ? 7 : (raw.bench ?? seats.find((s) => !taken.has(s)) ?? seats[0]),
          pr: raw.pr ?? members?.[0] ?? null,
          ticket: raw.ticket ?? null,
          ...(members?.length > 1 ? { members } : {}),
        };
        open.set(id, run);
        runs.push(run);
      }
      if (raw.runningAt) open.get(id).runningAt = second(raw.runningAt);
    }
  }
  for (const run of open.values()) Object.assign(run, { end: now, result: 'in_progress' });
  // A merge is done by the script itself: taking it is already working on it.
  for (const run of runs) if (run.role === 'merge') run.runningAt = run.takenAt;
  return runs.filter((run) => run.end > run.takenAt);
}

/** What one reply of the loop's console says about people, files and free benches. */
export function readReply(body) {
  const waits = [];
  const idle = {};
  for (const line of body.split('\n')) {
    const [, pr, reason] = line.match(/^OWNER PR #(\d+): (.*)$/) ?? [];
    const kind = reason && waitKind(reason);
    if (kind) waits.push({ pr: Number(pr), kind });
    const [, slot, why] = line.match(/^IDLE (\w+): (.*)$/) ?? [];
    if (slot) idle[slot] = causeOf(slot, why);
  }
  return { waits, idle };
}

/** Why the loop needs François, or undefined when the line only informs him. */
function waitKind(reason) {
  if (/^all green; .*guardrail files/.test(reason)) return 'approval';
  if (/^all green; /.test(reason)) return 'check';
  if (/^still failing after/.test(reason)) return 'stuck';
  if (/blocked: .*(waiting for François|François to approve|owner approv)/i.test(reason)) return 'approval';
  return undefined;
}

function causeOf(slot, why) {
  if (slot === 'writer') {
    const held = [...why.matchAll(/(T-\d{4}) for (#\d+|T-\d{4})/g)].map(([, ticket, by]) => ({ ticket, by }));
    if (held.length) return { cause: 'files', held };
    return { cause: /still to finish/.test(why) ? 'limit' : 'nothing' };
  }
  if (slot === 'planner') return { cause: /are ready or in open plans/.test(why) ? 'stock' : 'nothing' };
  return { cause: 'nothing' };
}

/** What waits for François, one period per PR. It ends at his approval, at the merge, or when the loop stops saying so. */
export function waitsFrom(replies, approvals, pulls, now) {
  const open = new Map();
  const waits = [];
  const close = (wait, at) => {
    const yes = approvals.find((a) => a.pr === wait.pr && a.at > wait.from && a.at <= at)?.at;
    wait.to = Math.min(at, yes ?? at, pulls.get(wait.pr)?.closedAt ?? at);
    if (yes) wait.answered = true;
    open.delete(wait.pr);
  };
  // The question disappears while a gate runs again on a newer main, but he has still not answered.
  const resumed = (pr, kind, at) =>
    waits.findLast((w) => w.pr === pr && w.kind === kind && !w.answered && at - w.to < SILENCE);
  for (const { at, waits: listed } of replies) {
    for (const wait of [...open.values()])
      if (!listed.some((w) => w.pr === wait.pr && w.kind === wait.kind)) close(wait, at);
    for (const { pr, kind } of listed) {
      if (open.has(pr)) continue;
      const wait = resumed(pr, kind, at) ?? { pr, kind, from: at };
      open.set(pr, wait);
      if (!waits.includes(wait)) waits.push(wait);
    }
  }
  for (const wait of [...open.values()]) {
    close(wait, now);
    if (wait.to === now) wait.open = true;
  }
  return waits.filter((wait) => wait.to - wait.from >= 1000);
}

/** Periods without any step of the journal. `stopped` holds the times of the stops François wanted. */
export function silencesFrom(steps, stopped, start, now) {
  // `watch` only checks that the loop is alive: it is written while the loop is stopped too.
  const alive = steps.filter((step) => step.at > start && !step.subject.startsWith('watch'));
  const times = [start, ...alive.map((step) => step.at), now];
  return times.slice(1).flatMap((to, i) => {
    const from = times[i];
    if (to - from < SILENCE) return [];
    const wanted = stopped.some((at) => at >= from - HOUR && at <= to);
    return [{ from, to, wanted }];
  });
}

const SLOT = { 1: 'writer', 2: 'writer', 3: 'planner', 4: 'spec', 5: 'rule', 6: 'merge', 7: 'lane' };

/** The empty periods of each bench, cut wherever the cause changes. */
export function emptyFrom({ runs, replies, waits, silences, start, now }) {
  const cuts = [...replies.map((r) => r.at), ...waits.flatMap((w) => [w.from, w.to]), ...silences.flatMap((s) => [s.from, s.to])];
  const empty = [];
  for (let bench = 1; bench <= 7; bench++) {
    const mine = runs.filter((run) => run.bench === bench).toSorted((a, b) => a.takenAt - b.takenAt);
    let from = start;
    for (const run of [...mine, { takenAt: now, end: now }]) {
      const to = Math.min(run.takenAt, now);
      const inside = cuts.filter((at) => at > from && at < to);
      const edges = [...new Set([from, ...inside, to])].toSorted((a, b) => a - b);
      for (let i = 1; i < edges.length; i++) {
        const why = causeAt(edges[i - 1], bench, replies, waits, silences);
        const last = empty.at(-1);
        const same = last?.bench === bench && last.to === edges[i - 1] && last.cause === why.cause;
        if (same && String(last.by) === String(why.by) && last.tickets === why.tickets) last.to = edges[i];
        else empty.push({ bench, from: edges[i - 1], to: edges[i], ...why });
      }
      from = Math.max(from, run.end);
    }
  }
  return empty;
}

function causeAt(at, bench, replies, waits, silences) {
  const silence = silences.find((s) => s.from <= at && s.to > at);
  if (silence) return { cause: silence.wanted ? 'stopped' : 'silent' };
  const idle = replies.findLast((reply) => reply.at <= at)?.idle;
  if (!idle) return { cause: 'unknown' };
  // Merging takes seconds: this bench is nearly always empty and that is normal.
  if (bench === 6) return { cause: 'nothing' };
  const said = idle[SLOT[bench]];
  // The last reply gave this bench work, or it was busy then: the loop has not looked again yet.
  if (!said) return { cause: 'turn' };
  if (said.cause !== 'files') return said;
  const byPr = new Map();
  for (const { by } of said.held) byPr.set(by, (byPr.get(by) ?? 0) + 1);
  const human = waits.filter((w) => w.kind !== 'stuck' && w.from <= at && w.to > at).map((w) => `#${w.pr}`);
  const mine = [...byPr].filter(([by]) => human.includes(by));
  // One PR that waits for François is enough to blame when it holds most of the tickets.
  const forHim = sum(mine.map(([, n]) => n));
  const forFrancois = forHim * 2 > said.held.length;
  const by = (forFrancois ? mine : [...byPr]).toSorted((a, b) => b[1] - a[1]).map(([name]) => name);
  return { cause: forFrancois ? 'francois' : 'files', by, tickets: forFrancois ? forHim : said.held.length };
}

/** Why a review or a gate failed, as rule ids and counts. The text stays in the private PR. */
export function failureFrom(role, body) {
  const lines = body.split('\n').slice(1);
  if (role === 'rule') {
    // Reviewers write "R-X-001 FAIL, file", "FAIL R-X-001: file" or only "R-X-001 — file".
    const failing = lines.filter(
      (line) => /R-[A-Z]+-\d{3}\S*:? FAIL\b|\bFAIL:? R-[A-Z]/.test(line) || (/^\W*R-[A-Z]+-\d{3}/.test(line) && !/\b(PASS|NOTE|N\/A)\b/i.test(line)),
    );
    const ids = failing.flatMap((line) => {
      const [, id, more] = line.match(/\b(R-[A-Z]+-\d{3})((?:\/\d{3})*)/);
      return [id, ...more.split('/').filter(Boolean).map((n) => id.slice(0, -3) + n)];
    });
    return { rules: [...new Set(ids)] };
  }
  if (role === 'spec') {
    const count = (word) => Number(body.match(new RegExp(`(\\d+) ${word}`, 'i'))?.[1] ?? 0);
    const named = lines.filter((line) => /\b(PARTIAL|MISSING|FAIL)\b/.test(line) && !/VERDICT|FAIL @|FAIL at/.test(line));
    return { unmet: count('partial') + count('missing') || named.length };
  }
  if (/^not ok \d+/m.test(body)) return { step: 'tests' };
  if (/error TS\d+/.test(body)) return { step: 'types' };
  if (/budget/i.test(body)) return { step: 'budgets' };
  return { step: 'other' };
}

const pipelineOf = (run, pulls) => run.ticket ?? pulls.get(run.pr)?.ticket ?? (run.pr ? `#${run.pr}` : run.role);

/** Handoffs inside a pipeline: what ended last before each run, when it explains that run. */
export function edgesFrom(runs, waits) {
  const kinds = {
    'write>spec': 'publish_to_review', 'write>rule': 'publish_to_review',
    'fix>spec': 'publish_to_review', 'fix>rule': 'publish_to_review',
    'spec>gate': 'review_to_gate', 'rule>gate': 'review_to_gate',
    'spec>fix': 'review_to_fix', 'rule>fix': 'review_to_fix', 'gate>fix': 'gate_to_fix',
    'gate>merge': 'passed_to_merge',
  };
  const edges = [];
  const lines = Map.groupBy(runs, (run) => run.pipeline);
  for (const line of lines.values()) {
    const sorted = line.toSorted((a, b) => a.takenAt - b.takenAt);
    for (const run of sorted) {
      const before = sorted.filter((r) => r.end <= run.takenAt && kinds[`${r.role}>${run.role}`]);
      const useful = before.filter((r) => run.role !== 'fix' || r.result === 'failed');
      const latest = Math.max(...useful.map((r) => r.end));
      for (const from of useful) {
        const both = run.role === 'gate' && !sorted.some((r) => r.role === from.role && r.takenAt > from.takenAt && r.end <= run.takenAt);
        if (from.end === latest || both) edges.push({ from: from.key, to: run.key, kind: kinds[`${from.role}>${run.role}`] });
      }
      const yes = waits.find((w) => w.answered && w.pr === run.pr && w.to <= run.takenAt && run.takenAt - w.to < 10 * MINUTE);
      const first = yes && !sorted.some((r) => r.takenAt >= yes.to && r.takenAt < run.takenAt);
      if (first) edges.push({ wait: yes.key, to: run.key, kind: 'approval_to_run' });
    }
  }
  return edges;
}

/** One line per ticket or PR: where its time went. */
export function pipelinesFrom(runs, waits, silences, pulls, now) {
  const groups = Map.groupBy(runs.filter((run) => run.pipeline !== 'planner'), (run) => run.pipeline);
  return [...groups].map(([name, all]) => {
    // A ticket sent back because another PR holds its files has not started yet.
    const first = all.findIndex((run) => !(run.role === 'write' && run.result === 'blocked'));
    const list = first < 0 ? all.slice(-1) : all.slice(first);
    const pr = list.findLast((run) => run.pr)?.pr ?? [...pulls.values()].find((p) => p.ticket === name)?.number ?? null;
    const pull = pulls.get(pr);
    const start = Math.min(...list.map((run) => run.takenAt));
    const merged = pull?.mergedAt ?? null;
    const end = merged ?? (pull?.closedAt || Math.max(...list.map((run) => run.end), pull ? now : 0));
    // Each moment counts once, for the first of these that explains it.
    const within = (periods) => periods.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a);
    const layers = [
      silences.map((s) => [s.from, s.to]),
      list.filter((run) => run.runningAt).map((run) => [run.runningAt, run.end]),
      list.map((run) => [run.takenAt, run.runningAt ?? run.end]),
      waits.filter((w) => w.pr === pr && w.kind !== 'stuck').map((w) => [w.from, w.to]),
    ].map(within);
    const upTo = layers.map((_, i) => union(layers.slice(0, i + 1).flat()));
    const [silent, work, launch, francois] = upTo.map((ms, i) => ms - (upTo[i - 1] ?? 0));
    const total = Math.max(0, end - start);
    const count = (role, result) => list.filter((run) => run.role === role && (!result || run.result === result)).length;
    return {
      ...{ name, pr, ticket: pull?.ticket ?? (name.startsWith('T-') ? name : null), title: pull?.title ?? null },
      ...{ state: merged ? 'merged' : pull?.closedAt ? 'closed' : pull ? 'open' : 'no PR', start, end },
      ...{ total, work, launch, francois, silent, other: total - upTo.at(-1) },
      sentBack: all.filter((run) => run.role === 'write' && run.result === 'blocked').length,
      ...{ fixes: count('fix', 'done'), failedReviews: count('spec', 'failed') + count('rule', 'failed'), failedGates: count('gate', 'failed') },
    };
  }).toSorted((a, b) => b.end - a.end);
}

/** Facts in, the two published files out. Pure, so that it can be tested. */
export function timelineFrom({ steps, replies, pulls, reviews, stopped, now }) {
  const start = Math.max(now - WINDOW, steps[0].at);
  const byNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  const approvals = steps.flatMap(({ at, subject }) => {
    // His yes reaches the loop as an approval, or as the retry of the step that waited for it.
    const pr = subject.match(/^(?:approve PR #|retry (?:fix|pr)-)(\d+)/)?.[1];
    return pr ? [{ at, pr: Number(pr) }] : [];
  });
  const inside = (from, to) => to > start && from < now;
  const runs = runsFrom(steps, byNumber, now).filter((run) => inside(run.takenAt, run.end));
  runs.sort((a, b) => a.takenAt - b.takenAt);
  runs.forEach((run, i) => {
    run.key = `E${i + 1}`;
    run.pipeline = pipelineOf(run, byNumber);
    if (run.result !== 'failed') return;
    const posted = (reviews.get(run.pr) ?? []).filter(
      (r) => r.role === run.role && r.result === 'fail' && Math.abs(r.at - run.end) < 5 * MINUTE,
    );
    const why = posted.toSorted((a, b) => Math.abs(a.at - run.end) - Math.abs(b.at - run.end))[0]?.why;
    if (why) run.why = why;
  });
  const waits = waitsFrom(replies, approvals, byNumber, now).filter((w) => inside(w.from, w.to));
  waits.forEach((wait, i) => {
    wait.key = `W${i + 1}`;
    wait.pipeline = byNumber.get(wait.pr)?.ticket ?? `#${wait.pr}`;
  });
  const silences = silencesFrom(steps, stopped, start, now);
  const empty = emptyFrom({ runs, replies, waits, silences, start, now });
  const pipelines = pipelinesFrom(runs, waits, silences, byNumber, now);
  const data = {
    ...{ version: 2, generatedAt: iso(now), docs: 'llms.txt', causesKnown: replies.length > 0 },
    ...{ start, end: now },
    runs: runs.map(({ key, role, bench, pipeline, pr, members, takenAt, runningAt, end, result, why }) => ({ key, role, bench, pipeline, pr, members, takenAt, runningAt, end, result, why })),
    edges: edgesFrom(runs, waits),
    waits: waits.map(({ key, pipeline, pr, kind, from, to, answered, open }) => ({ key, pipeline, pr, kind, from, to, answered, open })),
    empty,
    silences,
    pipelines,
  };
  return { data, summary: summaryFrom(data) };
}

/** The same facts as totals, in minutes and with readable dates: what an agent should read first. */
function summaryFrom({ runs, waits, empty, silences, pipelines, start, end }) {
  const over = (from, to) => ({
    ...{ from: iso(from), to: iso(to) },
    benches: NAMES.map((name, i) => {
      const mine = runs.filter((run) => run.bench === i + 1);
      // While the loop is silent nobody knows whether its agents work: that time is apart.
      const known = (a, b) => {
        const [x, y] = [Math.max(a, from), Math.min(b, to)];
        return Math.max(0, y - x) - (y > x ? sum(silences.map((s) => overlap(x, y, s.from, s.to))) : 0);
      };
      const spent = (a, b) => minutes(sum(mine.map((run) => known(a(run), b(run)))));
      const causes = {};
      for (const e of empty)
        if (e.bench === i + 1) causes[e.cause] = (causes[e.cause] ?? 0) + overlap(from, to, e.from, e.to);
      const why = Object.entries(causes).filter(([, ms]) => ms > 0).toSorted((a, b) => b[1] - a[1]);
      return {
        bench: name,
        activeMin: spent((r) => r.runningAt ?? r.end, (r) => r.end),
        launchMin: spent((r) => r.takenAt, (r) => r.runningAt ?? r.end),
        unknownMin: minutes(sum(mine.map((run) => sum(silences.map((s) => overlap(Math.max(from, s.from), Math.min(to, s.to), run.takenAt, run.end)))))),
        emptyMin: minutes(sum(why.map(([, ms]) => ms))),
        emptyByCauseMin: Object.fromEntries(why.map(([cause, ms]) => [cause, minutes(ms)])),
      };
    }),
    francoisMin: minutes(union(waits.filter((w) => w.kind !== 'stuck' && w.to > from && w.from < to).map((w) => [Math.max(from, w.from), Math.min(to, w.to)]))),
    failures: failuresIn(runs.filter((run) => run.end > from && run.end <= to)),
    merged: pipelines.filter((p) => p.state === 'merged' && p.end > from && p.end <= to).length,
  });
  return {
    ...{ version: 2, generatedAt: iso(end), docs: 'llms.txt', from: iso(start), to: iso(end) },
    periods: { last6h: over(Math.max(start, end - 6 * HOUR), end), last24h: over(Math.max(start, end - 24 * HOUR), end), all: over(start, end) },
    openWaits: waits.filter((w) => w.open).map((w) => ({ pr: w.pr, kind: w.kind, since: iso(w.from), minutes: minutes(w.to - w.from) })),
    silences: silences.map((s) => ({ from: iso(s.from), to: iso(s.to), minutes: minutes(s.to - s.from), wanted: s.wanted })),
    tickets: pipelines.map((p) => ({
      ...{ name: p.name, pr: p.pr, title: p.title, state: p.state, start: iso(p.start), end: iso(p.end) },
      ...{ totalMin: minutes(p.total), workMin: minutes(p.work), launchMin: minutes(p.launch), francoisMin: minutes(p.francois), silentMin: minutes(p.silent), otherWaitMin: minutes(p.other) },
      ...{ sentBack: p.sentBack, fixes: p.fixes, failedReviews: p.failedReviews, failedGates: p.failedGates },
    })),
  };
}

function failuresIn(runs) {
  const failed = runs.filter((run) => run.result === 'failed');
  const rules = {};
  for (const id of failed.flatMap((run) => run.why?.rules ?? [])) rules[id] = (rules[id] ?? 0) + 1;
  const of = (role) => ({ failed: failed.filter((r) => r.role === role).length, answered: runs.filter((r) => r.role === role && ['passed', 'failed'].includes(r.result)).length });
  return { spec: of('spec'), rule: of('rule'), gate: of('gate'), rules: Object.fromEntries(Object.entries(rules).toSorted((a, b) => b[1] - a[1])) };
}

// Below: everything that reads outside the process.

async function get(path) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    const r = spawnSync('gh', ['api', `repos/${REPO}/${path}`], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`GitHub ${path}: ${r.stderr.trim()}`);
    return JSON.parse(r.stdout);
  }
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' };
  const response = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`);
  return response.json();
}

async function pages(path, enough = () => false) {
  const all = [];
  for (let page = 1; ; page++) {
    const rows = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...rows);
    if (rows.length < 100 || enough(rows.at(-1))) return all;
  }
}

/** Every step of the journal with the runs its state lists, oldest first. */
function readSteps(engine, since) {
  const git = (args, input) => {
    const r = spawnSync('git', ['-C', engine, ...args], { input, encoding: 'utf8', maxBuffer: 1 << 30 });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
    return r.stdout;
  };
  const log = git(['log', '--reverse', `--since=${iso(since)}`, '--format=%H %ct %s', 'refs/remotes/origin/agent-loop']);
  const steps = log.split('\n').filter(Boolean).map((line) => {
    const [, sha, seconds, subject] = line.match(/^(\w+) (\d+) (.*)$/);
    return { sha, at: seconds * 1000, subject };
  });
  // One read for all states: a process for each would take minutes.
  const text = Buffer.from(git(['cat-file', '--batch'], steps.map((s) => `${s.sha}:loop-state.json\n`).join('')));
  let from = 0;
  for (const step of steps) {
    const line = text.indexOf(10, from);
    const size = Number(text.toString('utf8', from, line).split(' ')[2]);
    step.runs = JSON.parse(text.toString('utf8', line + 1, line + 1 + size)).runs ?? {};
    from = line + 1 + size + 1;
  }
  return steps;
}

async function readPulls(since) {
  const rows = await pages('pulls?state=all&sort=updated&direction=desc', (row) => Date.parse(row.updated_at) < since);
  const time = (text) => (text ? Date.parse(text) : null);
  return rows.map((row) => ({
    number: row.number,
    title: row.title,
    ticket: row.head.ref.match(/^task\/(T-\d{4})-/)?.[1] ?? null,
    closedAt: time(row.closed_at),
    mergedAt: time(row.merged_at),
  }));
}

/** The answers that agents and gates posted on a PR. A PR that cannot be read has none. */
async function readReviews(numbers) {
  const found = new Map();
  const queue = [...numbers];
  const lane = async () => {
    for (let pr = queue.shift(); pr; pr = queue.shift()) {
      const rows = await pages(`pulls/${pr}/reviews`).catch(() => []);
      const answers = rows.flatMap((row) => {
        const [, role, result] = row.body?.match(/^LOOP (spec|rule|gate) (PASS|FAIL) @/) ?? [];
        if (result !== 'FAIL') return [];
        return [{ at: Date.parse(row.submitted_at), role, result: 'fail', why: failureFrom(role, row.body) }];
      });
      found.set(pr, answers);
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  return found;
}

/** The replies of the loop's console. Without the right to read issues the causes stay unknown. */
async function readReplies(since) {
  try {
    const rows = await pages(`issues/comments?sort=updated&direction=desc&since=${iso(since)}`);
    const replies = rows.filter((row) => /^LOOP REPLY\n/.test(row.body) && /^## Agenda$/m.test(row.body));
    return replies.map((row) => ({ at: Date.parse(row.updated_at), ...readReply(row.body) })).toSorted((a, b) => a.at - b.at);
  } catch (error) {
    console.error(`timeline: the causes are left out: ${error.message}`);
    return [];
  }
}

export async function readFacts(engine, now = second(Date.now())) {
  // A run that started before the window can still reach into it.
  const since = now - WINDOW - 6 * HOUR;
  const steps = readSteps(engine, since);
  const pulls = await readPulls(since);
  const replies = await readReplies(since);
  const failing = new Set(steps.flatMap((s) => s.subject.match(/^(?:spec|rule|gate)-(\d+)-\S+ fail/)?.[1] ?? []).map(Number));
  const reviews = await readReviews(failing);
  const stopped = [Date.parse(readFileSync(new URL('stopped.txt', import.meta.url), 'utf8').trim())];
  return { steps, replies, pulls, reviews, stopped, now };
}

async function main([engine, out]) {
  const { data, summary } = timelineFrom(await readFacts(engine));
  writeFileSync(`${out}/data.json`, `${JSON.stringify(data)}\n`);
  writeFileSync(`${out}/summary.json`, `${JSON.stringify(summary, null, 1)}\n`);
  console.log(`timeline: ${data.runs.length} runs, ${data.waits.length} waits, causes ${data.causesKnown ? 'known' : 'unknown'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
