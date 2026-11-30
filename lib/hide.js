'use strict';

// `wsg hide <KEY>`: a tracker task the owner does not want listed in the epic. Its item under
// "## Other tasks" in tasks.md is removed with its indented sub-lines, and a comment at column 0,
// `<!-- hidden: KEY -->`, is written at the end of the section: Syncing skips the key from then on
// (docs/epic-guide.md → Syncing), and the tracker tasks wsg list gives leave it out even when a sync
// puts it back. Nothing is written to the tracker. Plans first with nothing touched, then writes
// tasks.md in a transaction (generate.guarded); the caller holds the epic's lock.

const path = require('node:path');
const W = require('./workspace');
const R = require('./reorder');
const { t } = require('./i18n');

// The section's lines with the item removed and the comment added (either may be skipped), as text
// with the line ends the text had: lines kept keep theirs, the new one gets the text's, the last line
// ends as the text did.
function withHidden(sec, item, key, addComment) {
  const rows = sec.lines.map((line, i) => ({ line, end: sec.ends[i] }));
  let end = sec.end;
  if (item) {
    let from = item.from;
    rows.splice(from, item.to - from);
    end -= item.to - from;
    const blankAt = (i) => rows[i].line.trim() === '';
    if (rows.slice(from, end).every((r) => r.line.trim() === '')) {
      // Nothing of the section after the gap: the blank lines before it would be left at its end.
      while (from > sec.start && blankAt(from - 1)) {
        rows.splice(--from, 1);
        end -= 1;
      }
    } else if (from > sec.start && blankAt(from - 1) && blankAt(from)) {
      // A blank line on both sides of the gap: one is enough.
      rows.splice(from, 1);
      end -= 1;
    }
  }
  if (addComment) {
    // After the last line of the section that is not blank; in a section left empty, after its
    // heading and a blank line. A heading that follows gets a blank line before it.
    let at = end;
    while (at > sec.start && rows[at - 1].line.trim() === '') at--;
    const comment = { line: `<!-- hidden: ${key} -->`, end: '' };
    const blank = () => ({ line: '', end: '' });
    if (at === sec.start) {
      if (at < end && rows[at].line.trim() === '') at++;
      else rows.splice(at++, 0, blank());
    }
    rows.splice(at, 0, comment);
    if (rows[at + 1] && rows[at + 1].line.trim() !== '') rows.splice(at + 1, 0, blank());
  }
  return rows.map((r, n) => {
    if (n < rows.length - 1) return r.line + (r.end || sec.eol);
    return r.line + (sec.final ? r.end || sec.eol : '');
  }).join('');
}

// The plan of `wsg hide <key>` in the epic: nothing touched. Returns { key, removed, commentAdded,
// changed, tasksMd, tasksMdUpdated, errors, warnings }: tasksMd the body of tasks.md to write (null:
// unchanged). A key hidden already and not listed changes nothing; one listed and hidden (a sync put
// it back) loses its item, the comment is not written twice.
function planHide(epicWs, state, key) {
  const G = require('./generate');
  const plan = { key: typeof key === 'string' ? key.trim() : key, removed: false, commentAdded: false, changed: false, tasksMd: null, tasksMdUpdated: false, errors: [], warnings: [] };
  const fail = (msg) => { plan.errors.push(msg); return plan; };
  if (W.isArchived(state)) return fail(t('reorder.archived', { epic: state.slug }));
  // A tracker key in any case (ACME-12, acme-12) or an issue number (#12), nothing else.
  const norm = typeof key === 'string' ? key.trim() : '';
  if (!/^([A-Za-z][A-Za-z0-9]+-\d+|#\d+)$/.test(norm)) return fail(t('hide.badKey', { key: norm }));
  const file = path.join(epicWs, 'tasks.md');
  let text;
  try {
    text = G.readOwned(epicWs, 'tasks.md');
  } catch (e) {
    return fail(e.message);
  }
  if (text === null) return fail(t('hide.noSection', { file }));
  const sec = R.trackerSection(text);
  if (!sec.found) return fail(t('hide.noSection', { file }));
  const bad = R.sectionProblem(sec, file);
  if (bad) return fail(bad);
  const item = sec.items.find((x) => x.key && R.sameKey(x.key, norm));
  const hidden = sec.hidden.find((h) => R.sameKey(h.key, norm));
  if (!item && !hidden) return fail(t('hide.unknown', { key: norm, file }));
  // The key as the item writes it; else as the comment does.
  plan.key = item ? item.key : hidden.key;
  plan.removed = !!item;
  plan.commentAdded = !hidden;
  plan.changed = plan.removed || plan.commentAdded;
  if (!plan.changed) return plan;
  plan.tasksMd = withHidden(sec, item, plan.key, plan.commentAdded);
  plan.tasksMdUpdated = plan.tasksMd !== text;
  return plan;
}

// The plan written in a transaction: tasks.md. A failure or Ctrl+C puts it back (generate.restore).
// Returns { tasksMdUpdated }.
function applyHide(epicWs, plan) {
  const G = require('./generate');
  return G.guarded((txn) => {
    const j = G.journal();
    txn.addRestore(epicWs, j);
    if (plan.tasksMd !== null) G.writeOwned(epicWs, 'tasks.md', plan.tasksMd, j);
    return { tasksMdUpdated: plan.tasksMd !== null };
  }, t('hide.rollingBack', { ws: epicWs }));
}

module.exports = { planHide, applyHide, withHidden };
