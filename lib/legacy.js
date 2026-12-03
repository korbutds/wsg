'use strict';

// What wsg reads in a workspace of wsg 0.1 (no .claude/wsg.json) to bring it to the current format in
// place: its kind, its title, its checkouts and its top-level symlinks to repositories. Read only:
// `wsg promote` (lib/promote.js) and `wsg upgrade` (lib/upgrade.js) plan with these, nothing here
// writes.

const fs = require('node:fs');
const path = require('node:path');
const G = require('./generate');
const g = require('./git');
const W = require('./workspace');
const S = require('./source');

// native: the names as they are on disk, as the CLI resolves the workspace (macOS compares without case).
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

// A link name taken as a source's: a plain file name, as a source made by wsg add would have.
const LINK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// What .claude/ws-kind says ("process" read as task), '' when there is none.
function kindFile(ws) {
  try { return W.kindOf(fs.readFileSync(path.join(ws, '.claude', 'ws-kind'), 'utf8').trim()); } catch { return ''; }
}

// The title a workspace of wsg 0.1 gives itself: the first `# ` heading of its AGENTS.md (or of the
// file given), or ''.
function headingOf(ws, file = 'AGENTS.md') {
  try {
    const m = /^# +(.+?)\s*$/m.exec(fs.readFileSync(path.join(ws, file), 'utf8'));
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

// The first symlink on the way from ws to rel, the file itself included: its path relative to ws, or null.
function linkOnPath(ws, rel) {
  const parts = rel.split(path.sep);
  for (let i = 1; i <= parts.length; i++) {
    const p = path.join(ws, ...parts.slice(0, i));
    const st = G.lstat(p);
    if (st && st.isSymbolicLink()) return path.relative(ws, p);
    if (!st) return null;
  }
  return null;
}

// Top-level directories that hold a .git, not through a link: a worktree or a repository of its own.
function checkoutsIn(ws) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(ws, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name === '.git') continue;
    if (G.lstat(path.join(ws, e.name, '.git'))) out.push(e.name);
  }
  return out.sort();
}

// The top-level symlinks: [{ name, target: what the link says, to: its real path or null }]. Two links
// to one repository: the one named like its folder goes first, so that one is taken and the other,
// a duplicate of it, is left alone.
function legacyLinks(ws) {
  return fs.readdirSync(ws).filter((name) => G.lstat(path.join(ws, name)).isSymbolicLink())
    .map((name) => ({ name, target: fs.readlinkSync(path.join(ws, name)), to: real(path.join(ws, name)) }))
    .sort((a, b) => (a.to && path.basename(a.to) === a.name ? 0 : 1) - (b.to && path.basename(b.to) === b.name ? 0 : 1)
      || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// A top-level symlink to the root of a git repository, as a link source of state: by the link's name,
// taken as it is (`wsg add --link` of an existing link, lib/source.js). The repo pointer is a task's,
// and anything else is no source. extra: what resolve takes besides (target, verify). Returns { spec }
// for a source, { spec: null, why } when resolve refuses it, { spec: null, why: '' } for no source.
function adoptLink(ws, link, state, extra = {}) {
  const { name, to } = link;
  if (S.isRepoPointer(ws, name) || !LINK_NAME.test(name) || !to || !g.isRepoRoot(to)) return { spec: null, why: '' };
  const r = S.resolve(to, { ...extra, mode: 'link', name }, { ws, state });
  if (!r.spec) return { spec: null, why: r.errors.join('; ') };
  const { adopt: _adopt, ...spec } = r.spec;
  return { spec, warnings: r.warnings };
}

module.exports = { real, LINK_NAME, kindFile, headingOf, linkOnPath, checkoutsIn, legacyLinks, adoptLink };
