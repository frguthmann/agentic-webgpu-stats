// What the timeline does not say by itself: why a bench was empty, what waits for François, why a check
// failed, and where the time of each ticket went. Reads the public timeline written by timeline.mjs, the
// journal of the engine, its PRs and the loop's console. This repository is public, so only names,
// numbers, times and fixed categories are written: never the text of a review or a reason.
//
//   node insights.mjs engine site/timeline.json site/timeline
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO = 'frguthmann/agentic_webgpu';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The loop writes at least every 30 minutes while it is alive, even when it has nothing to do.
const SILENCE = 45 * MINUTE;
const NAMES = ['implementer 1', 'implementer 2', 'planner', 'spec review', 'rule review', 'merge', 'gate'];
const sum = (values) => values.reduce((total, value) => total + value, 0);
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
  if (/blocked: .*(waiting for François|François to approve|owner (approv|authoriz|decision))/i.test(reason)) return 'approval';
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

const SLOT = { 1: 'writer', 2: 'writer', 3: 'planner', 4: 'spec', 5: 'rule', 6: 'merge', 7: 'writer', 8: 'lane' };

/** The empty periods of each bench, cut wherever the cause changes. */
export function emptyFrom({ runs, replies, waits, silences, start, now, bench7Since }) {
  const cuts = [...replies.map((r) => r.at), ...waits.flatMap((w) => [w.from, w.to]), ...silences.flatMap((s) => [s.from, s.to])];
  const empty = [];
  for (const bench of bench7Since===undefined?[1,2,3,4,5,6,8]:[1,2,3,4,5,6,7,8]) {
    const mine = runs.filter((run) => run.bench === bench).toSorted((a, b) => a.takenAt - b.takenAt);
    let from = bench===7?Math.max(start,bench7Since):start;
    for (const run of [...mine, { takenAt: now, end: now }]) {
      const to = Math.min(run.takenAt, now);
      // Another agent of this bench was still at work when this run started.
      if (to <= from) {
        from = Math.max(from, run.end);
        continue;
      }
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

/** The handoffs that timeline.mjs leaves out: the ones that lead to a fix or come from one, and his answers. */
export function edgesFrom(runs, waits) {
  const kinds = {
    'fix>spec': 'publish_to_review', 'fix>rule': 'publish_to_review',
    'spec>fix': 'review_to_fix', 'rule>fix': 'review_to_fix', 'gate>fix': 'gate_to_fix',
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
        if (from.end === latest) edges.push({ from: from.key, to: run.key, kind: kinds[`${from.role}>${run.role}`] });
      }
      const yes = waits.find((w) => w.answered && w.pr === run.pr && w.to <= run.takenAt && run.takenAt - w.to < 10 * MINUTE);
      const first = yes && !sorted.some((r) => r.takenAt >= yes.to && r.takenAt < run.takenAt);
      if (first) edges.push({ wait: yes.key, to: run.key, kind: 'approval_to_run' });
    }
  }
  return edges;
}

/** When an agent worked: the times it gave, else from the reported start to the recorded end. */
// The coordinator's receipt time is not an agent's work start. Use exact
// agent times first, then an observed lifecycle, then a confirmed reservation
// as an explicit upper bound (the same evidence as the public agent row).
const measured = (r) => r.began !== undefined && r.ended !== undefined;
const observed = (r) => !measured(r) && r.observedStart !== undefined && r.observedEnd !== undefined;
const confirmedGate = (r) => r.role === 'gate' && r.runningAt !== undefined && ['passed', 'failed'].includes(r.result);
const machine = (r) => ['gate', 'merge'].includes(r.role);
function workSpan(r) {
  if (measured(r)) return [r.began, r.ended];
  if (observed(r)) return [r.observedStart, r.observedEnd];
  if (machine(r)) return r.runningAt === undefined ? null : [r.runningAt, r.end];
  return r.runningAt !== undefined || ['done', 'passed', 'failed'].includes(r.result) ? [r.takenAt, r.end] : null;
}
const isKnownWork = (r) => measured(r) || confirmedGate(r);
const witnessesWork = (r) => isKnownWork(r) || observed(r);

function combined(periods) {
  const out = [];
  for (const [a,b] of periods.filter(([a,b]) => b>a).toSorted((x,y) => x[0]-y[0])) {
    const last=out.at(-1);
    if(last && a<=last[1]) last[1]=Math.max(last[1],b);
    else out.push([a,b]);
  }
  return out;
}
/** Remove exactly the witnessed part of a gap. Other benches / tickets remain unknown. */
function without(periods, covered) {
  const covers=combined(covered), out=[];
  let i=0;
  for(const [a,b] of combined(periods)) {
    let cursor=a;
    while(i<covers.length && covers[i][1]<=a)i++;
    for(let j=i;j<covers.length && covers[j][0]<b;j++) {
      const [x,y]=covers[j];
      if(x>cursor)out.push([cursor,Math.min(x,b)]);
      cursor=Math.max(cursor,y);
      if(cursor>=b)break;
    }
    if(cursor<b)out.push([cursor,b]);
  }
  return out;
}
const workSpans = (runs, predicate = () => true) =>
  runs.filter(predicate).map(workSpan).filter(Boolean);
const hiddenSpans = (runs, unknown) =>
  runs.flatMap((run) => (unknown.get(run.bench) ?? []).map((u) =>
    [Math.max(u.start, run.takenAt), Math.min(u.end, run.end)])).filter(([a,b]) => b>a);

/** One line per ticket or PR: where its time went. */
export function pipelinesFrom({ runs, waits, unknown, pulls, now, info }) {
  const groups = new Map();
  for (const run of runs)
    for (const alias of [run.pipeline, ...(run.relatedPipelines ?? [])]) {
      if (!groups.has(alias)) groups.set(alias, []);
      groups.get(alias).push(run);
    }
  return [...groups].flatMap(([alias, all]) => {
    const { pr: known, ticket } = info.get(alias);
    if (!known && !ticket) return [];
    // A ticket sent back because another PR holds its files has not started yet.
    const first = all.findIndex((run) => !(run.role === 'write' && run.answer === 'blocked'));
    const list = first < 0 ? all.slice(-1) : all.slice(first);
    const pr = known ?? [...pulls.values()].findLast((p) => p.ticket === ticket)?.number ?? null;
    const pull = pulls.get(pr);
    const start = Math.min(...list.map((run) => run.takenAt));
    const merged = pull?.mergedAt ?? null;
    const end = merged ?? (pull?.closedAt || Math.max(...list.map((run) => run.end), pull ? now : 0));
    // A Git reservation can outlive the authoritative PR closure. When the rolling
    // window crosses that closure, retain the run in the timeline but do not
    // invent a pipeline duration or count a merge outside the window.
    if (end < start) return [];
    // Each moment counts once, for the first of these that explains it.
    const within = (periods) => periods.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a);
    const hidden=without(within(hiddenSpans(list,unknown)),within(workSpans(list,witnessesWork)));
    const knownWork=within(workSpans(list,isKnownWork));
    const layers = [
      hidden,
      within(workSpans(list)),
      // Exact and observed lifecycle waiting stays in `other`. An unconfirmed
      // reservation is waiting, as is dispatch preparation for a machine.
      list.filter((run) => !workSpan(run) || machine(run))
        .map((run) => [run.takenAt, run.runningAt ?? run.end]),
      waits.filter((w) => w.pr === pr && w.kind !== 'stuck').map((w) => [w.from, w.to]),
    ].map(within);
    const upTo = layers.map((_, i) => union(layers.slice(0, i + 1).flat()));
    const [silent, work, launch, francois] = upTo.map((ms, i) => ms - (upTo[i - 1] ?? 0));
    const workUpperBound = Math.max(0, work - union(without(knownWork,hidden)));
    const total = Math.max(0, end - start);
    const count = (role, result) => list.filter((run) => run.role === role && (!result || run.result === result)).length;
    return {
      ...{ pipeline: alias, name: ticket ?? `#${pr}`, pr, ticket: ticket ?? null, title: pull?.title ?? null },
      ...{ state: merged ? 'merged' : pull?.closedAt ? 'closed' : pull ? 'open' : 'no PR', start, end },
      ...{ total, work, workUpperBound, launch, francois, silent, other: total - upTo.at(-1) },
      sentBack: all.filter((run) => run.role === 'write' && run.answer === 'blocked').length,
      ...{ fixes: count('fix', 'done'), failedReviews: count('spec', 'failed') + count('rule', 'failed'), failedGates: count('gate', 'failed') },
    };
  }).toSorted((a, b) => b.end - a.end);
}

/** Facts in, the two published files out. Pure, so that it can be tested. `timeline` is what timeline.mjs wrote. */
export function insightsFrom({ timeline, steps, replies, pulls, reviews, stopped }) {
  const { start } = timeline;
  // After the last step of the journal nothing is known.
  const now = timeline.observedThrough ?? start;
  // API reads can finish after the journal clone: do not claim future observations.
  steps = steps.filter(s => s.at <= now);
  replies = replies.filter(r => r.at <= now);
  pulls = pulls.map(p => ({ ...p, closedAt: p.closedAt <= now ? p.closedAt : null, mergedAt: p.mergedAt <= now ? p.mergedAt : null }));
  reviews = new Map([...reviews].map(([pr, rows]) => [pr, rows.filter(r => r.at <= now)]));
  const byNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  const info = new Map(timeline.pipelines.map((p) => [p.alias, p]));
  const aliasOf = (pr) => timeline.pipelines.find((p) => p.pr === pr)?.alias ?? null;
  const extended=timeline.bench7Since!==undefined;
  const unknown = Map.groupBy(timeline.unknown, (u) => !extended&&u.bench===7?8:u.bench);
  const answers = steps.flatMap(({ at, subject }) => {
    // His yes reaches the loop as an approval, or as the retry of the step that waited for it.
    const pr = subject.match(/^(?:approve PR #|retry (?:fix|pr)-)(\d+)/)?.[1];
    return pr ? [{ at, pr: Number(pr) }] : [];
  });
  const runs = timeline.runs.map((raw) => {
    const run = { ...raw, bench: raw.bench ?? 8, pr: info.get(raw.pipeline).pr, ticket: info.get(raw.pipeline).ticket };
    if (run.role === 'write' && steps.some((s) => Math.abs(s.at - run.end) < 2000 && s.subject === `write-${run.ticket} blocked`))
      run.answer = 'blocked';
    if (run.result !== 'failed') return run;
    const near = (r) => Math.abs(r.at - run.end);
    const prs = [run.pr, ...(run.relatedPipelines ?? []).map((alias) => info.get(alias).pr)];
    const posted = prs.flatMap((pr) => reviews.get(pr) ?? []).filter((r) => r.role === run.role && near(r) < 5 * MINUTE);
    const why = posted.toSorted((a, b) => near(a) - near(b))[0]?.why;
    return why ? { ...run, why } : run;
  });
  const waits = waitsFrom(replies, answers, byNumber, now)
    .filter((w) => w.to > start)
    .map((w, i) => ({ key: `W${i + 1}`, pipeline: aliasOf(w.pr), ...w }));
  const silences = silencesFrom(steps, stopped, start, now);
  // Before the first step there was no journal: a cause there would be invented.
  const first = Math.max(start, steps[0]?.at ?? now);
  const empty = emptyFrom({ runs, replies, waits, silences, start: first, now, bench7Since:timeline.bench7Since }).filter((e) => e.to > e.from);
  const pipelines = pipelinesFrom({ runs, waits, unknown, pulls: byNumber, now, info });
  const data = {
    ...{ version: extended?2:1, generatedAt: iso(timeline.end), causesKnown: replies.length > 0, from: first, to: now },
    runs: Object.fromEntries(runs.filter((r) => r.why || r.answer).map(({ id, why, answer }) => [id, { why, answer }])),
    edges: edgesFrom(runs, waits),
    waits: waits.map(({ key, pipeline, pr, kind, from, to, answered, open }) => ({ key, pipeline, pr, kind, from, to, answered, open })),
    empty:extended?empty:empty.map(e=>e.bench===8?{...e,bench:7}:e),
    silences,
    pipelines,
  };
  return { data, summary: summaryFrom({ ...data, runs, unknown, empty, extended }) };
}

/** The same facts as totals, in minutes and with readable dates: what an agent should read first. */
function summaryFrom({ runs, waits, empty, silences, pipelines, unknown, extended, from: start, to: end }) {
  const over = (from, to) => ({
    ...{ from: iso(from), to: iso(to) },
    benches: (extended?[...NAMES.slice(0,6),'implementer 3',NAMES[6]]:NAMES).map((name, i) => {
      const bench=!extended&&i===6?8:i+1;
      const mine = runs.filter((run) => run.bench === bench);
      // Raw journal gaps survive unless this bench has stronger positive
      // evidence for the same interval. A shared bench is not proved active
      // merely because an exact-timed agent held its reservation there.
      const cut = (periods) => periods.map(([a, b]) => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a);
      const hidden = without(cut(hiddenSpans(mine,unknown)),cut(workSpans(mine,witnessesWork)));
      const working = without(cut(workSpans(mine)),hidden);
      const exact = without(cut(workSpans(mine,isKnownWork)),hidden);
      const taken = cut(mine.map((run) => [run.takenAt, run.end]));
      const causes = {};
      for (const e of empty)
        if (e.bench === bench) causes[e.cause] = (causes[e.cause] ?? 0) + overlap(from, to, e.from, e.to);
      const why = Object.entries(causes).filter(([, ms]) => ms > 0).toSorted((a, b) => b[1] - a[1]);
      return {
        bench: name,
        activeMin: minutes(union(working)),
        activeUpperBoundMin: minutes(Math.max(0,union(working)-union(exact))),
        launchMin: minutes(Math.max(0,union(taken)-union(working)-union(hidden))),
        unknownMin: minutes(union(hidden)),
        emptyMin: minutes(sum(why.map(([, ms]) => ms))),
        emptyByCauseMin: Object.fromEntries(why.map(([cause, ms]) => [cause, minutes(ms)])),
      };
    }),
    francoisMin: minutes(union(waits.filter((w) => w.kind !== 'stuck' && w.to > from && w.from < to).map((w) => [Math.max(from, w.from), Math.min(to, w.to)]))),
    failures: failuresIn(runs.filter((run) => run.end > from && run.end <= to)),
    merged: pipelines.filter((p) => p.state === 'merged' && p.end > from && p.end <= to).length,
  });
  return {
    ...{ version: 1, generatedAt: iso(end), docs: 'llms.txt', from: iso(start), to: iso(end) },
    periods: { last6h: over(Math.max(start, end - 6 * HOUR), end), last24h: over(Math.max(start, end - 24 * HOUR), end), all: over(start, end) },
    openWaits: waits.filter((w) => w.open).map((w) => ({ pr: w.pr, kind: w.kind, since: iso(w.from), minutes: minutes(w.to - w.from) })),
    silences: silences.map((s) => ({ from: iso(s.from), to: iso(s.to), minutes: minutes(s.to - s.from), wanted: s.wanted })),
    tickets: pipelines.map((p) => ({
      ...{ name: p.name, pr: p.pr, title: p.title, state: p.state, start: iso(p.start), end: iso(p.end) },
      ...{ totalMin: minutes(p.total), workMin: minutes(p.work), workUpperBoundMin: minutes(p.workUpperBound), launchMin: minutes(p.launch), francoisMin: minutes(p.francois), silentMin: minutes(p.silent), otherWaitMin: minutes(p.other) },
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

/** The steps of the journal, oldest first. Its subjects say what happened; timeline.mjs reads the states. */
function readSteps(engine, since) {
  const args = ['-C', engine, 'log', '--first-parent', '--reverse', `--since-as-filter=@${Math.floor(since / 1000)}`, '--format=%ct %s', 'refs/remotes/origin/agent-loop'];
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error('the journal cannot be read');
  return r.stdout.split('\n').filter(Boolean).map((line) => {
    const [, seconds, subject] = line.match(/^(\d+) (.*)$/);
    return { at: seconds * 1000, subject };
  });
}

/** All pages at once: the console has thousands of comments. `most` is how many there can be. */
async function all(path, most) {
  const found = [];
  const queue = Array.from({ length: Math.ceil(most / 100) }, (_, i) => i + 1);
  const lane = async () => {
    for (let page = queue.shift(); page; page = queue.shift()) {
      const rows = await get(`${path}&per_page=100&page=${page}`);
      found.push(...rows);
      if (rows.length < 100) queue.length = 0;
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  return found;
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
    const issues = await pages(`issues?state=all&sort=updated&direction=desc&since=${iso(since)}`);
    // A console that is nearly full is closed and a new one takes over, so there can be two.
    const consoles = issues.filter((issue) => issue.title === 'Loop console' && !issue.pull_request);
    const read = consoles.map((issue) => all(`issues/${issue.number}/comments?since=${iso(since)}`, issue.comments));
    const rows = (await Promise.all(read)).flat();
    const replies = rows.filter((row) => /^LOOP REPLY\n/.test(row.body) && /^## Agenda$/m.test(row.body));
    return replies.map((row) => ({ at: Date.parse(row.updated_at), ...readReply(row.body) })).toSorted((a, b) => a.at - b.at);
  } catch (error) {
    console.error(`timeline: the causes are left out: ${error.message}`);
    return [];
  }
}

export async function readFacts(engine, timeline) {
  const since = timeline.start;
  const steps = readSteps(engine, since);
  // Before the first step the journal did not exist: nothing older can be explained.
  const from = Math.max(since, steps[0]?.at ?? timeline.end);
  const failing = new Set(steps.flatMap((s) => s.subject.match(/^(?:spec|rule|gate)-(\d+)-\S+ fail/)?.[1] ?? []).map(Number));
  const [pulls, replies, reviews] = await Promise.all([readPulls(from), readReplies(from), readReviews(failing)]);
  const stopped = [Date.parse(readFileSync(new URL('stopped.txt', import.meta.url), 'utf8').trim())];
  return { timeline, steps, replies, pulls, reviews, stopped };
}

async function main([engine, timeline, out, mode]) {
  const { data, summary } = insightsFrom(await readFacts(engine, JSON.parse(readFileSync(timeline, 'utf8'))));
  if (mode === "--public-live") {
    for (const p of data.pipelines) p.title = null; // No free-form private repository text in the fast feed.
  }
  writeFileSync(`${out}/insights.json`, `${JSON.stringify(data)}\n`);
  if (mode !== "--public-live") writeFileSync(`${out}/summary.json`, `${JSON.stringify(summary, null, 1)}\n`);
  console.log(`insights: ${data.waits.length} waits, causes ${data.causesKnown ? 'known' : 'unknown'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));

