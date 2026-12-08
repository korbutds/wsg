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
const { t } = require('./i18n');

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
  const lowest = Math.min(...ready.map(rank));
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

module.exports = { finished, blockedView, queueOf, cycleIn };
