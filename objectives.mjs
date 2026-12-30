// Publish only owner-directed engine objective labels, IDs and derived states.
// Private task text, goals, journal messages, PR titles and paths never enter the projection.
const TITLES = Object.freeze({
  'T-0504': 'Classified indexed opaque drawing',
  'cull-live-skinned-clip-envelopes': 'Cull live skinned clip envelopes',
  'open-local-skinned-visibility': 'Open local skinned packages',
  'render-single-authored-model-scene': 'Render one authored model scene',
  'bake-npot-base-color-mips': 'Bake NPOT base-color mips',
  'link-production-overlay-wesl': 'Link production WESL overlay',
  'resolve-untextured-material-colors': 'Resolve authored material colors',
  'bake-bordered-base-color-pages': 'Bake bordered base-color pages',
  'admit-large-resident-root-model': 'Admit larger resident root models',
  'cull-rigid-occurrences-before-clusters': 'Cull rigid occurrences before clusters',
  'recover-live-hiz-occlusion': 'Recover live Hi-Z occlusion',
  'large-root-replacement-and-picking': 'Replace and pick larger root models',
  'generate-live-panel-shader-layout': 'Generate live panel shader layouts',
  'sample-resident-virtual-texture-pages': 'Sample resident virtual texture pages',
  'resolve-untextured-directional-pbr': 'Resolve directional PBR lighting',
  'resolve-punctual-light-store': 'Resolve punctual lights',
  'bake-joint-normal-roughness-mips': 'Bake joint normal and roughness mips',
  'show-normal-mapped-pbr-surface': 'Shade a normal-mapped surface',
  'filter-runtime-geometric-specular-aa': 'Filter geometric specular aliasing at runtime',
  'stream-texture-pages-from-real-feedback': 'Stream texture pages from feedback',
  'render-authored-alpha-mask-visibility': 'Render authored alpha mask visibility',
  'activate-panel-pipeline-table': 'Activate the panel pipeline table',

});
const UNLISTED = 'New engine objective';
const publicTitles = new Set([...Object.values(TITLES), UNLISTED]);
const milestones = ['M3', 'M4', 'M5'];
const states = ['delivered', 'active', 'blocked', 'pending', 'unknown'];
const ticketId = x => typeof x === 'string' && /^T-\d{4}$/.test(x);
const slugId = x => typeof x === 'string' && x.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x);
const prId = x => Number.isSafeInteger(x) && x > 0;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const exact = (x, keys) => record(x) && Object.keys(x).sort().join(',') === [...keys].sort().join(',');
const timestamp = x => typeof x === 'string' && Number.isFinite(Date.parse(x));

export function validateObjectives(data) {
  const require = condition => { if (!condition) throw Error('Rejected public engine objectives'); };
  require(exact(data, ['version', 'observedAt', 'main', 'journalAt', 'entries']));
  require(data.version === 1 && timestamp(data.observedAt) && /^[a-f0-9]{40}$/.test(data.main));
  require(data.journalAt === null || timestamp(data.journalAt));
  require(Array.isArray(data.entries));
  for (const entry of data.entries) {
    require(exact(entry, ['milestone', 'title', 'status', 'ticket', 'relatedTicket', 'pr']));
    require(milestones.includes(entry.milestone) && publicTitles.has(entry.title) && states.includes(entry.status));
    require(entry.ticket === null || ticketId(entry.ticket));
    require(entry.relatedTicket === null || ticketId(entry.relatedTicket));
    require(entry.pr === null || prId(entry.pr));
    require(entry.relatedTicket !== entry.ticket || entry.relatedTicket === null);
    require(entry.status !== 'delivered' || (entry.ticket !== null && entry.relatedTicket === null));
  }
  return data;
}

/** Exact path evidence from the first-parent main history, not titles or an open PR. */
function deliveredEvidence(log) {
  const evidence = new Map();
  // Oldest first: later edits of a delivered ticket must not replace its original landing PR.
  for (const step of log.split('\0').slice(1).reverse()) {
    const [subject, ...paths] = step.trim().split('\n');
    if (!paths.some(path => /^(src|app|scripts)\//.test(path))) continue;
    const match = subject.match(/^Merge pull request #(\d+)\b|\(#(\d+)\)$/);
    const pr = match ? Number(match[1] ?? match[2]) : null;
    for (const path of paths) {
      const id = path.match(/^tasks\/(?:active|done)\/(T-\d{4})-[^/]+\.md$/)?.[1];
      if (id && !evidence.has(id)) evidence.set(id, prId(pr) ? pr : null);
    }
  }
  return evidence;
}

/** Normalize the only ticket metadata this exporter needs; use the engine's active-first order. */
function byTicket(tickets) {
  const byId = new Map();
  for (const ticket of tickets) {
    if (!ticketId(ticket.id) || !slugId(ticket.slug)) continue;
    if (!byId.has(ticket.id)) byId.set(ticket.id, ticket);
  }
  return byId;
}

const merged = ticket => ticket && (ticket.folder === 'done' || ['qa', 'done'].includes(ticket.status));

/** Journal evidence is matched by exact ticket/branch, or planner's exact assigned objective. */
function runEvidence(journal) {
  const tickets = new Map(), planning = new Set();
  for (const run of Object.values(journal.runs)) {
    if (!record(run) || !Number.isFinite(run.runningAt) || run.runningAt <= 0) continue;
    if (run.role === 'planner') {
      for (const id of Array.isArray(run.outcomes) ? run.outcomes : []) if (ticketId(id)) planning.add(id);
      for (const brief of Array.isArray(run.briefs) ? run.briefs : []) {
        if (slugId(brief?.slug)) planning.add(brief.slug);
      }
    }
    const add = (member, role) => {
      const id = member.branch?.match?.(/^task\/(T-\d{4})-[a-z0-9-]+$/)?.[1];
      if (id && prId(member.pr) && ['spec', 'rule', 'fix', 'gate', 'merge'].includes(role)) tickets.set(id, member.pr);
    };
    if (run.role === 'write' && ticketId(run.ticket) && !tickets.has(run.ticket)) tickets.set(run.ticket, null);
    add(run, run.role);
    if (run.role === 'gate' && Array.isArray(run.members)) for (const member of run.members) if (record(member)) add(member, run.role);
  }
  return { tickets, planning };
}

export function objectivesFrom({ queue, tickets, log, journal, main, observedAt, journalAt = null }) {
  // A malformed queue must not be silently presented as empty or complete. Goal prose is
  // private and is neither interpreted nor exported: length/format changes must not break
  // the public projection of otherwise valid identity and milestone fields.
  if (!Array.isArray(queue) || queue.some(item => !record(item))) throw Error('Invalid engine objective queue');
  const ids = byTicket(tickets);
  const knownJournal = record(journal) && record(journal.runs) && record(journal.blocked) && record(journal.questions) &&
    timestamp(journalAt);
  const active = knownJournal ? runEvidence(journal) : { tickets: new Map(), planning: new Set() };
  const holdKeys = new Set(knownJournal && record(journal.plannerQuestions)
    ? Object.entries(journal.plannerQuestions).filter(([id]) => Object.hasOwn(journal.questions, id)).map(([, key]) => key)
    : []);
  const evidence = deliveredEvidence(log);
  const blocking = id => {
    const block = knownJournal && journal.blocked['write-' + id];
    if (!record(block) || !Number.isFinite(block.until) || block.until <= Date.parse(observedAt)) return false;
    // A recorded dependency-only block ceases to be evidence once its dependencies are merged.
    const waits = block.waitsFor;
    return !(Array.isArray(waits) && waits.length && waits.every(dep => ticketId(dep) && merged(ids.get(dep))));
  };
  const closure = id => {
    const list = [], visited = new Set();
    const walk = key => {
      if (visited.has(key) || !ticketId(key)) return;
      visited.add(key);
      if (merged(ids.get(key))) return;
      list.push(key);
      for (const dep of ids.get(key)?.deps ?? []) walk(dep);
    };
    walk(id);
    return list;
  };
  const entries = [], seen = new Set();
  for (const item of queue) {
    const { ticket, slug } = item;
    if ((ticket === undefined) === (slug === undefined) ||
      (ticket !== undefined && !ticketId(ticket)) || (slug !== undefined && !slugId(slug)) ||
      typeof item.goal !== 'string' || !item.goal.trim())
      throw Error('Invalid engine objective queue entry');
    const milestone = item.milestone ?? 'M3';
    if (!milestones.includes(milestone)) throw Error('Invalid engine objective milestone');
    const matches = ticket ? [ids.get(ticket)].filter(Boolean) : [...ids.values()].filter(t => t.slug === slug);
    const found = matches.length === 1 ? matches[0] : null;
    const id = found?.id ?? ticket ?? null;
    const key = id ?? slug;
    if (seen.has(key)) throw Error('Duplicate engine objective');
    seen.add(key);
    const entry = { milestone, title: Object.hasOwn(TITLES, ticket ?? slug) ? TITLES[ticket ?? slug] : UNLISTED, status: 'unknown', ticket: id, relatedTicket: null, pr: null };
    // Mark delivered only for the exact integration ticket, not a prerequisite or a title match.
    if (found && merged(found) && evidence.has(id)) {
      entry.status = 'delivered';
      entry.pr = evidence.get(id);
    } else if (matches.length > 1 || (ticket && !found) || (found && merged(found))) {
      // A missing/ambiguous explicit ID or merged metadata without landing evidence is not a verdict.
    } else if (knownJournal) {
      const work = closure(id);
      if (holdKeys.has(id) || holdKeys.has(slug)) entry.status = 'blocked';
      else {
        const blocked = work.find(blocking);
        const running = work.find(dep => active.tickets.has(dep));
        if (blocked) {
          entry.status = 'blocked';
          entry.relatedTicket = blocked === id ? null : blocked;
          entry.pr = active.tickets.get(blocked) ?? null;
        } else if (running) {
          entry.status = 'active';
          entry.relatedTicket = running === id ? null : running;
          entry.pr = active.tickets.get(running) ?? null;
        } else if (active.planning.has(id) || active.planning.has(slug)) entry.status = 'active';
        else if (work.some(dep => !ids.has(dep))) entry.status = 'unknown';
        else entry.status = 'pending';
      }
    }
    entries.push(entry);
  }
  return validateObjectives({ version: 1, observedAt, main, journalAt: knownJournal ? journalAt : null, entries });
}
