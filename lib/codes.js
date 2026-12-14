'use strict';

// Task codes, TASK-NNNN: a stable name for each task of an epic, numbered by the epic (its state's
// "nextCode", see STATE_FILE in lib/workspace.js). `wsg new --epic` gives a new task the next code;
// `wsg codes` gives one to each task of the epic that has none — the tasks made before codes, done
// and archived ones included — in the order they were made: `created`, then the birth time of the
// task's directory (not of its state file, which every write replaces), then the slug. A code once
// given never changes, and a number is never given again.

const fs = require('node:fs');
const path = require('node:path');
const W = require('./workspace');
const lock = require('./lock');
const { t } = require('./i18n');

// When a task's directory was made, in ms; 0 when the file system can't say.
function bornAt(ws) {
  try {
    const st = fs.statSync(ws);
    return st.birthtimeMs > 0 ? st.birthtimeMs : 0;
  } catch {
    return 0;
  }
}

// The order of the tasks without a code: created (one without a date last), born, slug.
function madeOrder(x, y) {
  const cx = W.isDate(x.state.created) ? x.state.created : '9999-99-99';
  const cy = W.isDate(y.state.created) ? y.state.created : '9999-99-99';
  if (cx !== cy) return cx < cy ? -1 : 1;
  if (x.born !== y.born) return x.born - y.born;
  return x.task < y.task ? -1 : x.task > y.task ? 1 : 0;
}

// The codes the epic would give, planned with nothing written. epicState: the epic's state as read.
// Returns { start, assign: [{ task, path, code }], nextCode, changed, warnings, tasksMd }:
// start — the first number given (the counter, or past the highest number a task has, whichever is
// higher); assign — the tasks without a code, in the order they were made, each with its code;
// nextCode — the counter after; changed — there is something to give, the counter moves, or tasks.md
// is not as it renders (an older wsg's render drops the codes from its block: this puts them back);
// warnings — a code two tasks have (nothing is fixed), a task whose state doesn't read (skipped);
// tasksMd — { changed, warnings } of the epic's tasks.md as it would be rendered. Throws on a tasks.md
// block that can't be rendered.
function planCodes(epicWs, epicState) {
  const G = require('./generate');
  const warnings = [];
  const children = W.childrenOf(epicWs).filter((c) => !c.mismatch && W.isTaskDirectory(c.ws));
  const seen = new Map();
  let highest = 0;
  for (const c of children) {
    const n = W.codeNumber(c.state.code);
    if (n === null) continue;
    highest = Math.max(highest, n);
    const task = path.basename(c.ws);
    if (seen.has(c.state.code)) warnings.push(t('codes.twice', { code: c.state.code, list: `${seen.get(c.state.code)}, ${task}` }));
    else seen.set(c.state.code, task);
  }
  for (const task of G.unreadableTasks(epicWs)) warnings.push(t('codes.unreadable', { task }));
  const start = Math.max(Number.isSafeInteger(epicState.nextCode) ? epicState.nextCode : 1, highest + 1);
  const assign = children.filter((c) => c.state.code === undefined)
    .map((c) => ({ task: path.basename(c.ws), path: c.ws, state: c.state, born: bornAt(c.ws) }))
    .sort(madeOrder)
    .map((x, i) => ({ task: x.task, path: x.path, code: W.codeOf(start + i) }));
  const nextCode = start + assign.length;
  // tasks.md as it would be: the same children, the codes put in.
  const given = new Map(assign.map((a) => [a.path, a.code]));
  const planned = W.childrenOf(epicWs).map((c) => (given.has(c.ws) ? { ...c, state: { ...c.state, code: given.get(c.ws) } } : c));
  const r = G.renderTasks(epicWs, { ...epicState, nextCode }, null, planned);
  const changed = assign.length > 0 || (Number.isSafeInteger(epicState.nextCode) ? epicState.nextCode : 1) !== nextCode || r.changed;
  return { start, assign, nextCode, changed, warnings, tasksMd: { changed: r.changed, warnings: r.warnings } };
}

// The plan written: each task's state with its code, then the epic's state with the counter, then the
// epic's tasks.md — one transaction, a failure or a stop signal puts all of it back. The caller holds
// the epic's lock; each task's is taken here. A task another command holds: the whole run refused
// with nothing written (an error with .busy), or with opts.skipBusy (wsg new) skipped with a warning
// and no number kept for it — the tasks after it take the numbers on. An archived task gets its code
// as any other: only the one key changes, its archive record and version stay.
// Returns { assigned: [{ task, path, code }], nextCode, skipped: [task], tasksMdUpdated }.
async function applyCodes(epicWs, plan, opts = {}) {
  const G = require('./generate');
  const releases = [];
  const taken = [];
  const skipped = [];
  try {
    for (const a of plan.assign) {
      try {
        releases.push(lock.acquire(a.path, { signals: false }));
        taken.push(a);
      } catch (e) {
        if (!(e && e.busy && opts.skipBusy)) throw e;
        skipped.push(a.task);
        require('./ui').warn(t('codes.skippedBusy', { task: a.task }));
      }
    }
    const assigned = taken.map((a, i) => ({ task: a.task, path: a.path, code: W.codeOf(plan.start + i) }));
    const nextCode = plan.start + assigned.length;
    return await G.guarded((txn) => {
      for (const a of assigned) {
        // Read again under its lock: the plan was made before it was taken.
        const state = W.readState(a.path);
        if (state.code !== undefined || !state.epic) throw new Error(t('codes.changed', { task: a.task }));
        const j = G.journal();
        txn.addRestore(a.path, j);
        G.writeOwned(a.path, W.STATE_FILE, W.stateJson({ ...state, code: a.code }), j);
      }
      const je = G.journal();
      txn.addRestore(epicWs, je);
      const epic = W.epicState(epicWs);
      const next = { ...epic, nextCode };
      if (epic.nextCode !== nextCode) G.writeOwned(epicWs, W.STATE_FILE, W.stateJson(next), je);
      const r = G.renderTasks(epicWs, next);
      if (r.changed) G.writeOwned(epicWs, 'tasks.md', r.body, je);
      return { assigned, nextCode, skipped, tasksMdUpdated: r.changed };
    }, t('codes.rollingBack', { epic: path.basename(epicWs) }));
  } finally {
    for (const release of releases.reverse()) release();
  }
}

// The code a task made in (or moved into) the epic gets: { code, epicNext } — the code, and the
// epic's state with the counter past it. Past the highest number a task has too, whatever the counter
// says: a number is never given twice.
function takeCode(epicWs, epicState) {
  let highest = 0;
  // The same tasks planCodes counts: a dry run and the real run give the same code.
  for (const c of W.childrenOf(epicWs)) {
    if (c.mismatch || !W.isTaskDirectory(c.ws)) continue;
    const n = W.codeNumber(c.state.code);
    if (n !== null) highest = Math.max(highest, n);
  }
  const n = Math.max(Number.isSafeInteger(epicState.nextCode) ? epicState.nextCode : 1, highest + 1);
  return { code: W.codeOf(n), epicNext: { ...epicState, nextCode: n + 1 } };
}

// The state with its code put where `wsg new --epic` puts it — after the ticket, else after the epic
// link — or with none (code null).
function withCode(state, code) {
  const out = {};
  const { code: _old, ...rest } = state;
  const after = rest.ticket !== undefined ? 'ticket' : 'epic';
  for (const [k, v] of Object.entries(rest)) {
    out[k] = v;
    if (k === after && code) out.code = code;
  }
  if (code && out.code === undefined) out.code = code;
  return out;
}

module.exports = { planCodes, applyCodes, takeCode, withCode };
