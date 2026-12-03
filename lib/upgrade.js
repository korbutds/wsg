'use strict';

// `wsg upgrade`: a task of wsg 0.1 (no .claude/wsg.json) becomes a task of the current format in place.
// The directory and its path stay, and with them notes.md, .claude-memory, .learnings, the chats kept
// by its path, the rules there are, the worktrees on their branches and the symlinks. What is new is
// what wsg owns now: the state, with each source found in the folder taken as it is — a worktree
// (`.git` a file) of the repository git names, on its branch; a symlink to the root of a repository as
// a link; a symlink to a directory outside git as a reference — and the generated blocks, put into
// the files people and agents wrote. Read from the files wsg 0.1 wrote: each source's target and
// verification command, a reference's note. Nothing is fetched, no branch or worktree is touched.
// Plan, then apply, as wsg promote: everything is checked with nothing changed, and the apply is one
// transaction (generate.guarded) — a failure or a stop signal puts every file back. Refused: a folder
// already in the current format, an epic, a kind this wsg doesn't know, a folder not right in WS_ROOT,
// a worktree on a detached HEAD, of a repository that is gone or doesn't list it, a repository held
// twice, a symlink where it writes. A repository of its own in the folder (`.git` a directory) and any
// other symlink are left as they are, named.

const fs = require('node:fs');
const path = require('node:path');
const G = require('./generate');
const g = require('./git');
const T = require('./templates');
const W = require('./workspace');
const S = require('./source');
const L = require('./legacy');
const { t } = require('./i18n');

const { real } = L;
// Every block of a task: a workspace of wsg 0.1 has none of them, so none is "restored".
const FRESH = ['advisor', 'description', 'layout', 'verification', 'fresh-base', 'imports', 'sources'];
const SETTINGS = path.join('.claude', 'settings.json');
const KIND_FILE = path.join('.claude', 'ws-kind');
// What a process of wsg 0.1 had besides a task's: kept as plain files, named.
const PROCESS_FILES = ['journal.md', 'runs'];

// --- what wsg 0.1 wrote (lib/templates.js at v0.1.4; 0.1.0-0.1.3 wrote the same source lines)

const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const noteOf01 = (note) => (note ? ` ${capitalize(note.trim().replace(/\.$/, ''))}.` : '');
const RULES_LINE = (name, file) => `  Repository rules — \`${name}/${file}\`, read before the first edit.`;
// s: the source as adopted, at: the path wsg 0.1 gave a symlinked one (what its link says).
function layout01(s) {
  if (s.mode === 'worktree') return `- \`${s.name}/\` — git worktree, branch \`${s.branch}\`, target \`${s.target}\`.`;
  if (!s.reference) return `- \`${s.name}\` — symlink to the shared checkout \`${s.at}\`, target \`${s.target}\`.`;
  return `- \`${s.name}\` — symlink to \`${s.at}\`, not under git.${noteOf01(s.note)}`;
}
const row01 = (s) => (s.reference ? `| \`${s.name}\` | directory | — | ${s.note || '—'} |`
  : `| \`${s.name}\` | ${s.mode} | \`${s.branch || '—'}\` | \`${s.target}\` |`);
const TABLE01 = ['| Repository | Mode | Branch | Target |', '|---|---|---|---|'];
// The repository the 0.1 pointer and mr-target-branch.txt named: the first worktree, else the first repository.
const main01 = (list) => list.find((s) => s.mode === 'worktree') || list.find((s) => !s.reference);
function verify01(list) {
  const withVerify = list.filter((s) => s.verify);
  if (withVerify.length) return withVerify.map((s) => `- ${s.name}: \`${s.verify}\``);
  if (!list.length) return ['- None: the workspace has no sources to run a command against. Add one here if code appears.'];
  if (!list.some((s) => !s.reference)) return ['- None: the sources are documents, not code. Add a command here if code appears.'];
  return ['- FILL IN: no command was set when the workspace was created.'];
}
function sourcesTail01(list) {
  const main = main01(list);
  if (main) return [`Push and MR creation are done manually by the owner. \`mr-target-branch.txt\` refers to \`repo\` (${main.name}).`];
  if (list.length) return ['No git sources: this workspace will have no branches, MRs, or `repo` pointer.'];
  return ['None: the files of this work live in the workspace itself.'];
}
// The Launch section of 0.1's README, its lines after the heading; wsDirs: the paths 0.1 may have
// named the folder by (WS_ROOT as configured, or as it is on disk).
function launch01(list, wsDirs) {
  const addDirs = list.filter((s) => s.mode === 'link').map((s) => `--add-dir ${T.sh(s.at)}`).join(' ');
  return wsDirs.map((dir) => ['```bash', `cd ${T.sh(dir)} && claude`, `codex${addDirs ? ` ${addDirs}` : ''}`, '```',
    'Only from the workspace root: from a nested repo neither settings, rules, nor memory will load.']);
}

// The section under a `## ` heading, outside fences: { at, start, end } (the heading's line, the
// lines after it up to the next heading of level 1 or 2), or null.
function sectionOf(lines, heading) {
  const { inside } = G.fencedLines(lines);
  const at = lines.findIndex((l, i) => !inside[i] && l.replace(/\r$/, '') === heading);
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && (inside[end] || !/^#{1,2} /.test(lines[end]))) end++;
  return { at, start: at + 1, end };
}
const inSection = (sec, re) => (sec ? sec.lines.flatMap((l, i) => (re.test(l) ? [{ i: sec.start + i, l }] : [])) : []);
const withLines = (lines, sec) => (sec ? { ...sec, lines: lines.slice(sec.start, sec.end) } : null);

// What the 0.1 files say about each source, by name: { target, note, verify, order }. Read from
// the README sources table, the AGENTS.md Layout and Verification lines and the rules, as 0.1 wrote
// them; a line edited since is read where it still has 0.1's form.
function read01(ws, texts) {
  const info = new Map();
  const of = (name) => {
    if (!info.has(name)) info.set(name, {});
    return info.get(name);
  };
  const setIf = (o, key, value) => { if (o[key] === undefined && value !== undefined) o[key] = value; };
  let order = 0;
  const readme = texts.readme === null ? [] : texts.readme.split('\n');
  const sources = withLines(readme, sectionOf(readme, '## Sources'));
  for (const { l } of inSection(sources, /^\| `/)) {
    let m = /^\| `([^`]+)` \| (?:worktree|link) \| `[^`]*` \| `([^`]*)` \|$/.exec(l);
    if (m) {
      setIf(of(m[1]), 'targetReadme', m[2]);
      setIf(of(m[1]), 'orderReadme', order++);
      continue;
    }
    m = /^\| `([^`]+)` \| directory \| — \| (.*) \|$/.exec(l);
    if (m) {
      setIf(of(m[1]), 'note', m[2] === '—' ? '' : m[2]);
      setIf(of(m[1]), 'orderReadme', order++);
    }
  }
  const agents = texts.agents === null ? [] : texts.agents.split('\n');
  const layout = withLines(agents, sectionOf(agents, '## Layout'));
  order = 0;
  for (const { l } of inSection(layout, /^- `/)) {
    let m = /^- `([^`]+)\/` — git worktree, branch `[^`]*`, target `([^`]*)`\.$/.exec(l)
      || /^- `([^`]+)` — symlink to the shared checkout `.*`, target `([^`]*)`\.$/.exec(l);
    if (m) {
      setIf(of(m[1]), 'targetLayout', m[2]);
      setIf(of(m[1]), 'order', order++);
      continue;
    }
    m = /^- `([^`]+)` — symlink to `.*`, not under git\.(?: (.+))?$/.exec(l);
    if (m) {
      setIf(of(m[1]), 'noteLayout', m[2] ? m[2].replace(/\.$/, '') : '');
      setIf(of(m[1]), 'order', order++);
    }
  }
  const verification = withLines(agents, sectionOf(agents, '## Verification'));
  for (const { l } of inSection(verification, /^- [^ :`]+: `/)) {
    const m = /^- ([^ :`]+): `([^`]*)`$/.exec(l);
    if (m) setIf(of(m[1]), 'verifyAgents', m[2]);
  }
  return {
    // The rule of a source: its target and its verification command, in 0.1's form.
    rule(name) {
      let text = null;
      try { text = G.readOwned(ws, path.join('.claude', 'rules', `${name}.md`)); } catch { /* none to read */ }
      if (text === null) return {};
      const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
      const find = (re) => lines.map((l) => re.exec(l)).find(Boolean);
      const target = find(/^- Task branch: `[^`]*`, target `([^`]*)`\.$/) || find(/^- Target branch `([^`]*)`\.$/);
      const verify = find(/^- Verification: `([^`]*)`$/);
      return { target: target ? target[1] : undefined, verify: verify ? verify[1] : undefined };
    },
    of: (name) => info.get(name) || {},
  };
}

// The lines wsg 0.1 wrote for these sources, taken out where they are exactly as it wrote them: the
// managed blocks say the same now. An empty pair of markers takes the place of the first line taken
// out, so the block is rendered where the lines were. Returns { text, kept: [lines that differ] }.
//
// Invariant, not a finding: only a line equal to what wsg 0.1 would have written for the adopted
// sources goes — the Layout and Verification lines of AGENTS.md, the sources table of README.md with
// its header and the line under it, its Launch section (the sources block has one), the imports of
// CLAUDE.md. A line that differs (a branch switched since, a note edited, a source left alone) is
// text someone wrote or a fact wsg doesn't own: it stays, and the warning names it. The rest of the
// file — Why, Definition of done, Invariants, the owner's notes — is never touched.
function clean01(text, rel, list, wsDirs) {
  if (text === null) return { text, kept: [] };
  const lines = text.split('\n');
  const drop = new Set();
  // Lines put in before a line of the text, by its index: a pair of block markers, @AGENTS.md.
  const adds = new Map();
  const pair = (name) => [`<!-- wsg:${name} -->`, `<!-- /wsg:${name} -->`];
  const kept = [];
  const names = new Set(list.map((s) => s.name));
  // Each line of the section equal to one of want goes; the pair of block markers where the first was.
  const take = (sec, want, block, looksLike) => {
    if (!sec) return;
    let first = -1;
    for (let i = sec.start; i < sec.end; i++) {
      if (!want.includes(lines[i])) continue;
      drop.add(i);
      if (first < 0) first = i;
    }
    if (first >= 0 && block) adds.set(first, pair(block));
    for (let i = sec.start; i < sec.end; i++) if (!drop.has(i) && looksLike(lines[i])) kept.push(lines[i]);
  };
  const named = (re) => (l) => {
    const m = re.exec(l);
    return !!m && names.has(m[1]);
  };
  if (rel === 'AGENTS.md') {
    const layout = sectionOf(lines, '## Layout');
    take(layout, list.map(layout01), 'layout', named(/^- `([^`/]+)\/?`/));
    // A worktree's rules line goes only right after its own line, gone too.
    if (layout) {
      for (const s of list.filter((x) => x.mode === 'worktree')) {
        const i = [...drop].find((n) => lines[n] === layout01(s));
        if (i !== undefined && i + 1 < layout.end && [RULES_LINE(s.name, 'AGENTS.md'), RULES_LINE(s.name, 'CLAUDE.md')].includes(lines[i + 1])) drop.add(i + 1);
      }
    }
    take(sectionOf(lines, '## Verification'), verify01(list), 'verification', named(/^- ([^ :`]+): `/));
  } else if (rel === 'README.md') {
    const sec = sectionOf(lines, '## Sources');
    take(sec, [...list.map(row01), ...sourcesTail01(list)], 'sources', named(/^\| `([^`]+)` \|/));
    // The header goes with the last row. A row left (a source left alone, a row edited, a branch
    // switched since) keeps its table whole, the header with it, and the block goes after the table,
    // never between its lines.
    if (sec) {
      const isRow = (i) => /^\|/.test(lines[i]);
      const rows = [];
      for (let i = sec.start; i < sec.end; i++) if (isRow(i) && !TABLE01.includes(lines[i]) && !drop.has(i)) rows.push(i);
      for (const at of [...adds.keys()]) if (at >= sec.start && at < sec.end) adds.delete(at);
      if (!rows.length) {
        const header = [];
        for (let i = sec.start; i < sec.end; i++) if (TABLE01.includes(lines[i])) header.push(i);
        header.forEach((i) => drop.add(i));
        // The pair stands where the table began.
        const first = [...drop].filter((i) => i >= sec.start && i < sec.end).sort((a, b) => a - b)[0];
        if (first !== undefined) adds.set(first, pair('sources'));
      } else {
        // The header and the rows kept stay one table; the block goes after its last line.
        let end = rows[rows.length - 1];
        while (end + 1 < sec.end && isRow(end + 1)) end++;
        adds.set(end + 1, ['', ...pair('sources')]);
        for (const i of rows) if (!kept.includes(lines[i])) kept.push(lines[i]);
      }
    }
    // The Launch section, when it is 0.1's as written: the sources block has it now.
    const launch = sectionOf(lines, '## Launch');
    if (launch) {
      const body = lines.slice(launch.start, launch.end).filter((l) => l.trim() !== '');
      if (launch01(list, wsDirs).some((want) => want.length === body.length && want.every((l, i) => l === body[i]))) {
        for (let i = launch.at; i < launch.end; i++) drop.add(i);
      } else kept.push('## Launch');
    }
  } else if (rel === 'CLAUDE.md') {
    // Right under @AGENTS.md, where 0.1 put them; the imports block goes there too.
    const want = list.filter((s) => s.mode === 'worktree').map((s) => `@${s.name}/AGENTS.md`);
    const { inside } = G.fencedLines(lines);
    const from = lines.findIndex((l, i) => !inside[i] && l === '@AGENTS.md');
    for (let i = from + 1; from >= 0 && i < lines.length && /^@\S/.test(lines[i]); i++) if (want.includes(lines[i])) drop.add(i);
    // AGENTS.md is there after the upgrade, made if need be: CLAUDE.md imports it where a task's
    // CLAUDE.md has it, under the title.
    if (from < 0) {
      const title = lines.findIndex((l, i) => !inside[i] && /^# /.test(l));
      if (title >= 0) adds.set(title + 1, ['', '@AGENTS.md']);
      else adds.set(0, ['@AGENTS.md', '']);
    }
  }
  if (!drop.size && !adds.size) return { text, kept };
  // Out with the lines; a blank line the removal left next to another goes too.
  const out = [];
  let gap = false;
  for (let i = 0; i < lines.length; i++) {
    if (adds.has(i)) {
      out.push(...adds.get(i));
      gap = false;
    }
    if (drop.has(i)) {
      gap = true;
      continue;
    }
    if (gap && lines[i].trim() === '' && out.length && out[out.length - 1].trim() === '') continue;
    out.push(lines[i]);
    gap = false;
  }
  // Put in after the last line.
  if (adds.has(lines.length)) out.push(...adds.get(lines.length));
  return { text: out.join('\n'), kept };
}

// The day the folder was made, as YYYY-MM-DD in local time; today when the file system has no birth time.
function createdOf(ws) {
  let st = null;
  try { st = fs.statSync(ws); } catch { /* today */ }
  const born = st && st.birthtime;
  if (!born || Number.isNaN(born.getTime()) || born.getTime() <= 0) return T.today();
  const pad = (n) => String(n).padStart(2, '0');
  return `${born.getFullYear()}-${pad(born.getMonth() + 1)}-${pad(born.getDate())}`;
}

// The worktree at dir, as git has it: { main, branch } — main, the real path of the checkout whose
// .git holds it — or { reason, why } when it can't be taken. Read only.
function worktreeOf(ws, name) {
  const dir = path.join(ws, name);
  const r = g.gitRun(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const missing = () => {
    let gitdir = '?';
    try {
      const m = /^gitdir: *(.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'));
      if (m) gitdir = m[1];
    } catch { /* said as ? */ }
    return { reason: 'mainMissing', why: t('upgrade.mainMissing', { name, gitdir, path: dir }) };
  };
  if (!r.ok || !r.stdout.trim()) return missing();
  const common = r.stdout.trim();
  if (path.basename(common) !== '.git') return { reason: 'commonDir', why: t('upgrade.commonDir', { name, dir: common }) };
  const main = real(path.dirname(common));
  if (!main || !g.isRepoRoot(main)) return missing();
  const here = real(dir);
  const listed = g.gitRun(main, ['worktree', 'list', '--porcelain']);
  const trees = listed.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice(9)) || l.slice(9));
  if (!listed.ok || !trees.includes(here)) return { reason: 'unregistered', why: t('upgrade.unregistered', { name, main, path: dir }) };
  const head = g.gitRun(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const branch = head.ok ? head.stdout.trim() : '';
  if (!branch) return { reason: 'detached', why: t('upgrade.detached', { name, sha: g.headShort(dir) || '?', path: dir }) };
  return { main, branch };
}

// `wsg upgrade`, planned with nothing changed. ws: the folder as it is on disk (a real path); cfg:
// WS_ROOT. Returns the plan: what refuses it in errors.
function planUpgrade(ws, cfg) {
  const rootCfg = path.resolve(cfg.WS_ROOT);
  const root = real(rootCfg) || rootCfg;
  const slug = path.basename(ws);
  const current = W.hasState(ws);
  let rawKind = '';
  try { rawKind = fs.readFileSync(path.join(ws, KIND_FILE), 'utf8').trim(); } catch { /* the oldest: a task */ }
  let kind = W.kindOf(rawKind) || 'task';
  if (current) {
    try { kind = W.readState(ws).kind; } catch { /* the kind ws-kind says */ }
  }
  const p = {
    ws,
    slug,
    legacy: !current,
    kind,
    title: L.headingOf(ws) || L.headingOf(ws, 'CLAUDE.md') || slug,
    next: null,
    read: {},
    texts: {},
    files: {},
    dirs: [],
    rewrites: [],
    creates: [],
    adopted: [],
    leftAlone: [],
    verifyMissing: [],
    skipSettings: false,
    dropDirs: [],
    fresh: FRESH,
    blockers: { worktrees: [] },
    errors: [],
    warnings: [],
  };
  const err = (m) => p.errors.push(m);
  if (current) {
    err(t('upgrade.current', { ws }));
    return p;
  }
  if (!W.KINDS.includes(kind)) {
    err(t('upgrade.unknownKind', { ws, kind: rawKind }));
    return p;
  }
  if (kind === 'epic') {
    err(t('upgrade.isEpic', { ws }));
    return p;
  }
  if (path.dirname(ws) !== root) err(t('upgrade.outsideRoot', { ws, root }));
  const bad = W.slugError(slug);
  if (bad) err(t('workspace.badSlug', { slug, why: bad }));

  // Where it writes: never through a symlink. The repo pointer is a link itself, rendered as one.
  const writes = ['AGENTS.md', 'CLAUDE.md', 'README.md', KIND_FILE, W.STATE_FILE, 'mr-target-branch.txt'];
  for (const rel of writes) {
    const at = L.linkOnPath(ws, rel);
    if (at) err(t('upgrade.symlink', { path: at, ws }));
  }
  if (p.errors.length) return p;

  try {
    const read = (rel) => G.readOwned(ws, rel);
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'README.md']) p.read[rel] = read(rel);
    const info = read01(ws, { agents: p.read['AGENTS.md'], readme: p.read['README.md'] });
    const pointer = S.isRepoPointer(ws, 'repo') ? fs.readlinkSync(path.join(ws, 'repo')) : '';
    let mrTarget = '';
    try { mrTarget = (read('mr-target-branch.txt') || '').trim(); } catch { /* refused above when it is a link */ }
    // A source's target: mr-target-branch.txt for the one the pointer names, else what README,
    // Layout or its rule says; undefined: the repository's default (S.defaultTarget).
    const targetOf = (name) => {
      const i = info.of(name);
      const found = (name === pointer && mrTarget) || i.targetReadme || i.targetLayout || info.rule(name).target;
      return found && found !== '—' ? found : undefined;
    };
    const verifyOf = (name) => info.rule(name).verify || info.of(name).verifyAgents;
    const noteOf = (name) => {
      const i = info.of(name);
      return i.note !== undefined ? i.note : i.noteLayout;
    };

    let next = G.skeletonState({ kind: 'task', slug, title: p.title, personalRules: /^## Owner rules\b/m.test(p.read['AGENTS.md'] || '') });
    next = { ...next, created: createdOf(ws) };
    // at: the path wsg 0.1 wrote for a symlinked source — what its link says.
    const at = new Map();
    const blocked = (name, reason, why) => {
      p.blockers.worktrees.push({ name, path: path.join(ws, name), reason });
      err(why);
    };
    const leave = (name, target, why) => {
      p.leftAlone.push({ name, target });
      if (why) p.warnings.push(why);
    };

    // The worktrees: a directory whose .git is a file. A repository of its own stays as it is.
    const trees = [];
    for (const e of fs.readdirSync(ws, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isDirectory() || e.name === '.git') continue;
      const st = G.lstat(path.join(ws, e.name, '.git'));
      if (!st) continue;
      if (!st.isFile()) {
        leave(e.name, path.join(ws, e.name), t('upgrade.ownClone', { name: e.name }));
        continue;
      }
      if (!L.LINK_NAME.test(e.name)) {
        leave(e.name, path.join(ws, e.name), t('upgrade.notAdopted', { name: e.name, why: t('upgrade.badName') }));
        continue;
      }
      const w = worktreeOf(ws, e.name);
      if (w.reason) {
        blocked(e.name, w.reason, w.why);
        continue;
      }
      const twin = trees.find((x) => x.main === w.main);
      if (twin) {
        blocked(e.name, 'duplicate', t('upgrade.duplicate', { name: e.name, other: twin.name, path: w.main }));
        continue;
      }
      trees.push({ name: e.name, ...w });
    }
    for (const w of trees) {
      const r = S.adoptWorktree(w.main, { name: w.name, branch: w.branch, target: targetOf(w.name), verify: verifyOf(w.name) }, { ws, state: next });
      if (!r.spec) {
        blocked(w.name, 'refused', t('upgrade.refused', { name: w.name, why: r.errors.join('; ') }));
        continue;
      }
      next = { ...next, sources: [...next.sources, r.spec] };
    }

    // The symlinks: to the root of a repository a link, to a directory outside git a reference. The
    // repo pointer is the task's own; anything else stays as it is.
    for (const link of L.legacyLinks(ws)) {
      const { name, target, to } = link;
      if (S.isRepoPointer(ws, name)) continue;
      if (!L.LINK_NAME.test(name) || !to) {
        leave(name, target);
        continue;
      }
      if (g.isRepoRoot(to)) {
        const tree = trees.find((x) => x.main === to);
        if (tree) {
          blocked(tree.name, 'duplicate', t('upgrade.duplicate', { name, other: tree.name, path: to }));
          continue;
        }
        const extra = { target: targetOf(name), verify: verifyOf(name) };
        const r = L.adoptLink(ws, link, next, extra);
        if (!r.spec) {
          leave(name, target, r.why ? t('upgrade.notAdopted', { name, why: r.why }) : '');
          continue;
        }
        p.warnings.push(...r.warnings);
        next = { ...next, sources: [...next.sources, r.spec] };
        at.set(name, target);
        continue;
      }
      let st = null;
      try { st = fs.statSync(to); } catch { /* left alone */ }
      if (!st || !st.isDirectory() || g.isRepo(to)) {
        leave(name, target);
        continue;
      }
      const r = S.adoptReference(to, { name, note: noteOf(name), verify: verifyOf(name) }, { ws, state: next });
      if (!r.spec) {
        leave(name, target, t('upgrade.notAdopted', { name, why: r.errors.join('; ') }));
        continue;
      }
      next = { ...next, sources: [...next.sources, r.spec] };
      at.set(name, target);
    }
    p.leftAlone.sort((a, b) => (a.name < b.name ? -1 : 1));
    if (p.errors.length) return p;

    // The order wsg 0.1 had them in (its Layout, else its README table), so the main repository —
    // the one the repo pointer names — stays the first, and the pointer as it is.
    const rank = (s) => {
      const i = info.of(s.name);
      return i.order !== undefined ? i.order : i.orderReadme !== undefined ? 1000 + i.orderReadme : 2000;
    };
    const sources = next.sources.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
    const named = sources.find((s) => s.name === pointer);
    if (named && T.mainSource({ sources }) !== named && (named.mode === 'worktree' || !sources.some((s) => s.mode === 'worktree'))) {
      sources.splice(sources.indexOf(named), 1);
      sources.unshift(named);
    }
    next = { ...next, sources };
    p.next = next;
    p.adopted = sources.map((s) => ({ name: s.name, path: s.path, mode: s.mode, branch: s.branch, target: s.target, verify: s.verify, reference: s.reference }));
    p.verifyMissing = sources.filter((s) => !s.reference && !s.verify).map((s) => s.name);

    // A rule where there is none; one there is the owner's, kept byte for byte.
    for (const s of sources) {
      const rel = path.join('.claude', 'rules', `${s.name}.md`);
      const link = L.linkOnPath(ws, rel);
      if (link === rel) continue;
      if (link) {
        err(t('upgrade.symlink', { path: link, ws }));
        continue;
      }
      if (G.lstat(path.join(ws, rel))) continue;
      p.files[rel] = T.ruleMd(s);
    }
    if (!G.lstat(path.join(ws, KIND_FILE))) p.files[KIND_FILE] = 'task\n';

    // settings.json is rendered (additionalDirectories), unless it is no file of JSON: then it stays.
    // None there: made from the template of a task, as wsg new makes it (wsg check asks for one).
    // A directory wsg 0.1 listed by the path its link says, the same as a source's real path, goes:
    // the source's is there.
    const sst = G.lstat(path.join(ws, SETTINGS));
    if (!sst) {
      p.files[SETTINGS] = T.settingsJson({}, { ws, wsRoot: cfg.WS_ROOT, state: next });
    } else {
      let why = '';
      let j = null;
      if (sst.isSymbolicLink()) why = 'a symlink';
      else {
        try {
          j = JSON.parse(G.readOwned(ws, SETTINGS));
          if (!j || typeof j !== 'object' || Array.isArray(j)) why = 'not a JSON object';
        } catch (e) {
          why = (e && e.message) || String(e);
        }
      }
      if (why) {
        p.skipSettings = true;
        p.warnings.push(t('upgrade.settingsSkipped', { file: SETTINGS, why }));
      } else {
        const had = j.permissions && Array.isArray(j.permissions.additionalDirectories) ? j.permissions.additionalDirectories : [];
        const linked = W.extraDirs(next);
        p.dropDirs = had.filter((d) => typeof d === 'string' && !linked.includes(d) && linked.includes(real(d)));
      }
    }
    for (const rel of Object.keys(p.files)) {
      for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) {
        if (!G.lstat(path.join(ws, d)) && !p.dirs.includes(d)) p.dirs.push(d);
      }
    }
    p.dirs.sort((a, b) => a.length - b.length);
    if (p.errors.length) return p;

    // The lines of wsg 0.1 for these sources, taken out; AGENTS.md made where there is only CLAUDE.md.
    const list = sources.map((s) => ({ ...s, at: at.get(s.name) || s.path }));
    const wsDirs = [...new Set([ws, path.join(cfg.WS_ROOT, slug), path.join(rootCfg, slug)])];
    for (const rel of ['AGENTS.md', 'README.md', 'CLAUDE.md']) {
      const c = clean01(p.read[rel], rel, list, wsDirs);
      if (c.text !== p.read[rel]) p.texts[rel] = c.text;
      for (const line of c.kept) p.warnings.push(t('upgrade.lineKept', { file: rel, line }));
    }
    if (p.read['AGENTS.md'] === null) {
      const has = (file) => (r) => fs.existsSync(path.join(ws, r.name, file));
      p.texts['AGENTS.md'] = T.agentsMd({ kind: 'task', slug, title: p.title, personalRules: false },
        { ws, state: next, globalMemory: '', hasAgentsMd: has('AGENTS.md'), hasClaudeMd: has('CLAUDE.md') });
    }

    const rendered = G.computeRender(ws, next, null, p.dropDirs, { fresh: FRESH, texts: p.texts, skipSettings: p.skipSettings });
    // settings.json made by the apply first is there for its render.
    const made = t('gen.fileMissing', { file: SETTINGS });
    p.warnings.push(...rendered.warnings.filter((w) => !(w === made && SETTINGS in p.files)));
    const rewrites = [];
    const creates = Object.keys(p.files);
    for (const rel of G.changedFiles(rendered)) (G.lstat(path.join(ws, rel)) ? rewrites : creates).push(rel);
    p.rewrites = rewrites.sort().map((f) => path.join(ws, f));
    p.creates = creates.sort().map((f) => path.join(ws, f));
  } catch (e) {
    if (e && e.name === 'Interrupted') throw e;
    err(e.message);
    return p;
  }

  // Said, never refused.
  if (rawKind === 'process') {
    const files = [...PROCESS_FILES.filter((f) => G.lstat(path.join(ws, f))),
      ...(() => { try { return fs.readdirSync(path.join(ws, '.claude', 'skills')).sort().map((d) => path.join('.claude', 'skills', d)); } catch { return []; } })()];
    p.warnings.push(t('upgrade.processFiles', { list: files.join(', ') || '—' }));
  }
  if (p.leftAlone.length) p.warnings.push(t('upgrade.leftAlone', { list: p.leftAlone.map((x) => x.name).join(', ') }));
  if (p.verifyMissing.length) p.warnings.push(t('upgrade.verifyMissing', { list: p.verifyMissing.join(', ') }));
  const cwd = real(process.cwd());
  if (cwd && (cwd === ws || cwd.startsWith(ws + path.sep))) p.warnings.push(t('upgrade.cwdInside'));
  p.warnings.push(t('upgrade.sessions'));
  return p;
}

// The planned upgrade, applied in one transaction: the directories and files made (the rules, ws-kind),
// then the render of the task — the state, the blocks put into the files as planned, settings.json,
// the pointer and mr-target-branch.txt where they differ. A file changed since the plan read it is no
// longer what the plan rewrites: refused, and all of it put back, as on a failure or a stop signal.
// The caller holds the lock.
function applyUpgrade(plan) {
  return G.guarded((txn) => {
    const { ws } = plan;
    for (const [rel, text] of Object.entries(plan.read)) {
      if (G.readOwned(ws, rel) !== text) throw new Error(t('upgrade.changedSince', { file: rel }));
    }
    // Made first, so their undo runs after the files in them are gone.
    for (const d of plan.dirs) {
      fs.mkdirSync(path.join(ws, d));
      txn.add(() => { try { fs.rmdirSync(path.join(ws, d)); } catch { /* not empty: something of someone else's */ } });
    }
    const j = G.journal();
    txn.addRestore(ws, j);
    for (const [rel, body] of Object.entries(plan.files)) G.writeOwned(ws, rel, body, j, { create: true });
    const rendered = G.computeRender(ws, plan.next, null, plan.dropDirs, { fresh: plan.fresh, texts: plan.texts, skipSettings: plan.skipSettings });
    G.applyRender(ws, { ...rendered, warnings: [] }, j);
    return {};
  }, t('upgrade.rollingBack', { ws: plan.ws }));
}

// The result --json gives, plan or done: every key always there, the paths absolute
// (docs/json-contract.md).
function upgradeResult(plan) {
  return {
    workspace: plan.ws,
    slug: plan.slug,
    kind: plan.kind,
    legacy: plan.legacy,
    title: plan.title,
    changed: !plan.errors.length,
    rewrites: plan.rewrites,
    creates: plan.creates,
    adopted: plan.adopted,
    leftAlone: plan.leftAlone,
    verifyMissing: plan.verifyMissing,
    blockers: plan.blockers,
  };
}

module.exports = { planUpgrade, applyUpgrade, upgradeResult };
