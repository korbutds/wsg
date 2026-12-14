'use strict';

// The queue of an epic's tasks: which one is next, which are ready, what a task waits for. Each task
// keeps its own place in it (lib/workspace.js STATE_FILE): "wave" — tasks of one wave may run in
// parallel, a lower wave ranks first, a task without one after every wave — and "blocked" — a record
// with the tasks it waits for (lifted by itself once they are all done) or, without them, a manual
// block that only `wsg unblock` lifts. Waves only rank: a task waits for another only through its
// record. The order inside a wave is the epic's taskOrder (`wsg reorder`).
// `wsg wave`, `wsg block` and `wsg unblock` write a task's state and render its epic's tasks.md, as
// `wsg status` does; `wsg next` and `wsg list` read the queue from the states.

const path = require('node:path');
const W = require('./workspace');
const T = require('./templates');
const i18n = require('./i18n');
const { t } = i18n;

// Whether a task counts as done for the tasks that wait for it: done, or archived when it was done.
const finished = (state) => !!state && (W.statusOf(state) === 'done'
  || (state.archive !== undefined && !!state.archive.previous && state.archive.previous.status === 'done'));

// A "blocked" record as the results give it, every key there: { date, reason: text or null, waits:
// [slugs] }, or null for none.
const blockedView = (b) => (b && typeof b === 'object'
  ? { date: b.date, reason: typeof b.reason === 'string' ? b.reason : null, waits: Array.isArray(b.waits) ? [...b.waits] : [] }
  : null);

// Where each task of an epic stands in its queue. tasks: the epic's tasks in its order, each
// { slug, status, archived, finished, wave, blocked, started } — status null for a task whose state
// does not read; archived: true or false; finished: finished(state); wave: a number or null; blocked:
// the record or null; started: work on it has begun. Returns Map slug -> { queue, waitingFor }.
// Only an open task that is not archived is in the queue; any other has queue null. queue, the first
// that holds: "blocked" — a record without waits; "waiting" — waitingFor is not empty; "started";
// "ready" — the rest, and "next" for the ready ones of the lowest wave that has one, a task without
// a wave last. waitingFor: the tasks of its record it still waits for — not finished, or no task of
// the epic at all; [] for a task out of the queue.
function queueOf(tasks) {
  const done = new Set(tasks.filter((x) => x.finished).map((x) => x.slug));
  const out = new Map();
  for (const x of tasks) {
    if (x.status !== 'open' || x.archived) {
      out.set(x.slug, { queue: null, waitingFor: [] });
      continue;
    }
    const waits = x.blocked && Array.isArray(x.blocked.waits) ? x.blocked.waits : [];
    const waitingFor = waits.filter((s) => !done.has(s));
    const queue = x.blocked && !waits.length ? 'blocked' : waitingFor.length ? 'waiting' : x.started ? 'started' : 'ready';
    out.set(x.slug, { queue, waitingFor });
  }
  const rank = (x) => (W.waveOk(x.wave) ? x.wave : Infinity);
  const ready = tasks.filter((x) => out.get(x.slug).queue === 'ready');
  const lowest = ready.reduce((wave, task) => Math.min(wave, rank(task)), Infinity);
  for (const x of ready) if (rank(x) === lowest) out.get(x.slug).queue = 'next';
  return out;
}

// Whether giving the task slug the waits closes a circle: the circle as slugs, from slug back to it
// ([a, b, a]: a waits for b, b for a), or null. tasks: the epic's tasks, each { slug, blocked }; the
// record slug has now is replaced by waits.
function cycleIn(tasks, slug, waits) {
  const edges = new Map(tasks.map((x) => [x.slug, x.blocked && Array.isArray(x.blocked.waits) ? x.blocked.waits : []]));
  edges.set(slug, waits);
  const seen = new Set();
  const walk = (at, trail) => {
    for (const to of edges.get(at) || []) {
      if (to === slug) return [...trail, to];
      if (seen.has(to)) continue;
      seen.add(to);
      const found = walk(to, [...trail, to]);
      if (found) return found;
    }
    return null;
  };
  return walk(slug, [slug]);
}

function epicForTask(ws, state) {
  if (state.kind !== 'task' || !state.epic) throw new Error(t('queue.notEpicTask', { ws }));
  const epicWs = W.epicOf(ws, state);
  const epic = W.epicState(epicWs);
  if (state.epic.slug !== epic.slug || !W.isTaskDirectory(ws)) throw new Error(t('queue.notEpicTask', { ws }));
  return { epicWs, epic };
}

// Validate membership and plan the tasks.md render before writing. Reads may inspect archived tasks.
// archived: the i18n key of the refusal for an archived task.
function planChange(ws, state, next, changed, setting = true, standalone = false, archived = 'queue.archived') {
  const out = { epicWs: null, epic: null, tasksMdUpdated: false, errors: [], warnings: [] };
  try {
    if (!standalone || state.epic) Object.assign(out, epicForTask(ws, state));
  } catch (e) {
    out.errors.push(e.message);
    return out;
  }
  if (setting && W.isArchived(state)) {
    const name = state.epic ? `${state.epic.slug}/${path.basename(ws)}` : path.basename(ws);
    out.errors.push(t(archived, { ws, name }));
    return out;
  }
  if (!changed) return out;
  const problem = W.stateProblem(next);
  if (problem) {
    out.errors.push(problem);
    return out;
  }
  if (!out.epicWs) return out;
  const G = require('./generate');
  try {
    const r = G.renderTasks(out.epicWs, out.epic, { ws, state: next });
    out.tasksMdUpdated = r.changed;
    out.warnings.push(...r.warnings);
    for (const name of G.unreadableTasks(out.epicWs)) out.warnings.push(t('status.siblingUnreadable', { task: name }));
  } catch (e) {
    out.errors.push(e.message);
  }
  return out;
}

// The state without the key k.
const without = (state, k) => {
  const { [k]: _gone, ...rest } = state;
  return rest;
};

// The first line the templates (lib/templates.js) give each task file: the prefix, then the title.
// test/title.test.js checks it against a task `wsg new` makes. checklist.md, spec.md and plan.md
// have it in the task's language (lang).
const TITLE_HEADINGS = Object.freeze({
  'AGENTS.md': () => '# ',
  'CLAUDE.md': () => '# ',
  'README.md': (slug) => `# ${slug} — `,
  'notes.md': () => '# Notes: ',
  'checklist.md': (slug, lang = 'en') => `# ${i18n.tIn(lang, 'file.checklist')}: `,
  'spec.md': (slug, lang = 'en') => `# ${i18n.tIn(lang, 'file.spec')}: `,
  'plan.md': (slug, lang = 'en') => `# ${i18n.tIn(lang, 'file.plan')}: `,
  '.learnings/LEARNINGS.md': () => '# LEARNINGS — ',
  '.learnings/ERRORS.md': () => '# ERRORS — ',
});

// Only the exact heading made by the template is ours to replace. Keep the newline and the rest
// of the file as bytes, including for old files with CRLF or local edits in the body. lang: the task's
// language (state.lang); a heading in another language of the catalog is the template's too (a task
// made before it kept its language has English ones) and keeps its prefix.
function titleHeadings(ws, slug, prev, title, lang) {
  const G = require('./generate');
  const edits = [];
  const warnings = [];
  for (const [rel, prefix] of Object.entries(TITLE_HEADINGS)) {
    const prefixes = [...new Set([lang, ...Object.keys(i18n.catalogs)].map((l) => prefix(slug, l || 'en')))];
    if (rel === 'plan.md' && G.lstat(path.join(ws, rel))?.isSymbolicLink()) {
      warnings.push(t('queue.linkedPlan', { file: rel }));
      continue;
    }
    const before = G.readOwned(ws, rel, null);
    if (before === null) continue;
    const newline = before.indexOf(0x0a);
    let lineEnd = newline === -1 ? before.length : newline;
    if (newline > 0 && before[newline - 1] === 0x0d) lineEnd--;
    const first = before.subarray(0, lineEnd);
    const heading = prefixes.find((h) => first.equals(Buffer.from(h + prev)));
    if (heading !== undefined) {
      edits.push({ rel, before, body: Buffer.concat([Buffer.from(heading + title), before.subarray(lineEnd)]) });
    } else warnings.push(t('queue.foreignHeading', { file: rel }));
  }
  return { edits, warnings };
}

// `wsg wave <task> [N|none|--from-title]`, with nothing written. value: undefined to read the wave,
// "none" to clear it, else the wave to set, 1..WAVE_MAX. With fromTitle the wave comes from the
// title and the title loses its prefix, even when the wave already has the requested value.
function planWave(ws, state, value, fromTitle = false) {
  const previous = W.waveOk(state.wave) ? state.wave : null;
  const previousTitle = typeof state.title === 'string' ? state.title : null;
  const errors = [];
  let wave = previous;
  let title = previousTitle;
  if (fromTitle) {
    const prefix = /^(\d+)\.\s+/.exec(previousTitle || '');
    if (!prefix || prefix[0].length === previousTitle.length) errors.push(t('queue.noTitlePrefix'));
    else {
      const n = Number(prefix[1]);
      if (!W.waveOk(n)) errors.push(t('queue.badTitleWave', { value: prefix[1], max: W.WAVE_MAX }));
      else {
        wave = n;
        title = previousTitle.slice(prefix[0].length);
      }
    }
  } else if (value === 'none') wave = null;
  else if (value !== undefined) {
    const n = /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
    if (W.waveOk(n)) wave = n;
    else errors.push(t('queue.badWave', { value, max: W.WAVE_MAX }));
  }
  const changed = !errors.length && (wave !== previous || title !== previousTitle);
  let next = !changed ? state : wave === null ? without(state, 'wave') : { ...state, wave };
  if (title !== previousTitle) next = { ...next, title };
  const c = planChange(ws, state, next, changed, fromTitle || value !== undefined);
  let edits = [];
  if (fromTitle && !errors.length && !c.errors.length) {
    try {
      const headings = titleHeadings(ws, state.slug, previousTitle, title, state.lang);
      edits = headings.edits;
      c.warnings.push(...headings.warnings);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return {
    next, wave, previous, changed, title, previousTitle, files: edits.map((e) => e.rel), edits,
    epicWs: c.epicWs, epic: c.epic, tasksMdUpdated: c.tasksMdUpdated, errors: [...errors, ...c.errors], warnings: c.warnings,
  };
}

// `wsg title <task> ["<title>"]`, with nothing written. value: undefined to read the title, else the
// new one, trimmed; empty or more than one line is refused. A task without a title has its slug as
// the title, as `wsg new` writes it into the headings. A task without an epic is renamed too, without
// tasks.md; an archived one is refused, a done one is not. Returns { next, title, previousTitle,
// changed, files, edits, epicWs, epic, tasksMdUpdated, errors, warnings }: files, the headings to
// rewrite (titleHeadings).
function planTitle(ws, state, value) {
  // An empty title is none, as wsg list reads it (lib/list.js).
  const previousTitle = typeof state.title === 'string' && state.title ? state.title : null;
  const slug = typeof state.slug === 'string' ? state.slug : path.basename(ws);
  const old = previousTitle ?? slug;
  const errors = [];
  let title = old;
  if (value !== undefined) {
    const trimmed = String(value).trim();
    if (!trimmed) errors.push(t('title.empty'));
    else if (/[\r\n]/.test(trimmed)) errors.push(t('title.multiline'));
    else title = trimmed;
  }
  const changed = !errors.length && title !== old;
  const next = changed ? { ...state, title } : state;
  const c = planChange(ws, state, next, changed, value !== undefined, true, 'title.archived');
  let edits = [];
  if (changed && !c.errors.length) {
    try {
      const headings = titleHeadings(ws, slug, old, title, state.lang);
      edits = headings.edits.filter((e) => !e.body.equals(e.before));
      c.warnings.push(...headings.warnings);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return {
    next, title, previousTitle, changed, files: edits.map((e) => e.rel), edits, rollingBack: 'title.rollingBack',
    epicWs: c.epicWs, epic: c.epic, tasksMdUpdated: c.tasksMdUpdated, errors: [...errors, ...c.errors], warnings: c.warnings,
  };
}

// `wsg block <task> [--reason T] [--waits a,b]`, with nothing written: the record replaced by one of
// today with what is given. given: { reason, waits } — the flags' values as given, undefined when not.
// A record with the same reason and waits is a no-op that keeps its date. Refused: a done task, a
// reason that is no one line, a wait that is no other task of the epic or closes a circle. Returns
// { next, blocked, previous, changed, epicWs, epic, tasksMdUpdated, errors, warnings }: blocked and
// previous as blockedView gives them.
function planBlock(ws, state, given) {
  const errors = [];
  const slug = path.basename(ws);
  const record = { date: T.today() };
  if (given.reason !== undefined) {
    const bad = W.reasonProblem(given.reason);
    if (bad) errors.push(bad);
    else record.reason = String(given.reason).trim();
  }
  if (given.waits !== undefined) {
    const waits = [...new Set(String(given.waits).split(',').map((s) => s.trim()).filter(Boolean))];
    if (!waits.length) errors.push(t('queue.waitsEmpty'));
    for (const s of waits) {
      if (!W.KEBAB.test(s)) errors.push(t('queue.badWait', { slug: s }));
      else if (s === slug) errors.push(t('queue.selfWait', { task: slug }));
    }
    record.waits = waits;
  }
  const previous = blockedView(state.blocked);
  const after = blockedView(record);
  const same = previous !== null && previous.reason === after.reason && previous.waits.join() === after.waits.join();
  const changed = !errors.length && !same;
  if (W.statusOf(state) === 'done' && !W.isArchived(state)) errors.push(t('queue.done', { task: slug }));
  // The waits against the epic's tasks as they are: each one of them, and no circle.
  if (!errors.length && state.epic && record.waits) {
    try {
      const tasks = W.childrenOf(W.epicOf(ws, state)).filter((c) => !c.mismatch && W.isTaskDirectory(c.ws))
        .map((c) => ({ slug: path.basename(c.ws), blocked: c.state.blocked || null }));
      const names = tasks.map((x) => x.slug);
      for (const s of record.waits) {
        if (!names.includes(s)) errors.push(t('queue.unknownWait', { slug: s, epic: state.epic.slug, tasks: names.filter((n) => n !== slug).join(', ') || '-' }));
      }
      const circle = errors.length ? null : cycleIn(tasks, slug, record.waits);
      if (circle) errors.push(t('queue.cycle', { list: circle.join(' -> ') }));
    } catch (e) {
      errors.push(e.message);
    }
  }
  const next = changed && !errors.length ? { ...state, blocked: record } : state;
  const c = planChange(ws, state, next, changed && !errors.length);
  return {
    next,
    blocked: changed && !errors.length ? after : previous,
    previous,
    changed: changed && !errors.length,
    epicWs: c.epicWs, epic: c.epic, tasksMdUpdated: c.tasksMdUpdated, errors: [...c.errors, ...errors], warnings: c.warnings,
  };
}

// `wsg unblock <task>`, with nothing written: the record removed; a task without one is a no-op.
// Returns what planBlock returns.
function planUnblock(ws, state) {
  const previous = blockedView(state.blocked);
  const changed = previous !== null;
  const next = changed ? without(state, 'blocked') : state;
  const c = planChange(ws, state, next, changed);
  return {
    next, blocked: null, previous, changed,
    epicWs: c.epicWs, epic: c.epic, tasksMdUpdated: c.tasksMdUpdated, errors: c.errors, warnings: c.warnings,
  };
}

// `wsg start <task>`: record the first day of work. The date survives status changes and moves.
function planStart(ws, state) {
  const previous = state.started ?? null;
  const changed = previous === null;
  const started = previous ?? T.today();
  const next = changed ? { ...state, started } : state;
  if (W.statusOf(state) === 'done') {
    const task = state.epic ? `${state.epic.slug}/${path.basename(ws)}` : path.basename(ws);
    return {
      next: state, started: previous, previous, changed: false, epicWs: null, epic: null, tasksMdUpdated: false,
      errors: [t('queue.startDone', { task })], warnings: [],
    };
  }
  const c = planChange(ws, state, next, changed, true, true);
  if (c.errors.length) return { next: state, started: previous, previous, changed: false, ...c };
  return { next, started, previous, changed, ...c };
}

const missingWaits = (blocked, slugs) => (blocked?.waits || []).filter((slug) => !slugs.has(slug));

// What planWave, planTitle, planBlock, planUnblock or planStart planned, written: the task's state first, then the epic's
// tasks.md, rendered from the states on disk. One transaction: a failure or a stop signal puts both
// back; plan.rollingBack, the i18n key of the message then (queue.rollingBack without one). The caller
// holds the epic's lock, then the task's. Returns { tasksMdUpdated }.
function applyQueue(ws, plan) {
  const G = require('./generate');
  return G.guarded((txn) => {
    const j = G.journal();
    txn.addRestore(ws, j);
    G.writeOwned(ws, W.STATE_FILE, W.stateJson(plan.next), j);
    for (const { rel, before, body } of plan.edits || []) {
      const current = G.readOwned(ws, rel, null);
      if (current === null || !current.equals(before)) throw new Error(t('queue.headingChanged', { file: rel }));
      G.writeOwned(ws, rel, body, j);
    }
    if (!plan.epicWs) return { tasksMdUpdated: false };
    const je = G.journal();
    txn.addRestore(plan.epicWs, je);
    // Its warnings were the plan's.
    const r = G.renderTasks(plan.epicWs, plan.epic);
    if (r.changed) G.writeOwned(plan.epicWs, 'tasks.md', r.body, je);
    return { tasksMdUpdated: r.changed };
  }, t(plan.rollingBack || 'queue.rollingBack', { ws }));
}

// `wsg next <epic>`: the queue of an epic, from its entry of `wsg list` (lib/list.js), so the two
// can't disagree. Returns { workspace, epic, wave, next, ready, started, waiting, blocked }: each
// list of tasks in the epic's order, a task { slug, path, title, description, ticket, code, wave, queue,
// blocked, waitingFor }; ready holds the next ones too; wave: the wave of the next ones, null when
// none is ready or they have none.
function nextOf(epic) {
  const view = (x) => ({
    slug: x.slug, path: x.path, title: x.title, description: x.description, ticket: x.ticket, code: x.code,
    wave: x.wave, queue: x.queue, blocked: x.blocked, waitingFor: x.waitingFor,
  });
  const of = (...queues) => epic.tasks.filter((x) => queues.includes(x.queue)).map(view);
  const next = of('next');
  return {
    workspace: epic.path,
    epic: epic.slug,
    wave: next.length ? next[0].wave : null,
    next,
    ready: of('next', 'ready'),
    started: of('started'),
    waiting: of('waiting'),
    blocked: of('blocked'),
  };
}

module.exports = { finished, blockedView, missingWaits, queueOf, cycleIn, epicForTask, TITLE_HEADINGS, planWave, planTitle, planBlock, planUnblock, planStart, applyQueue, nextOf };
