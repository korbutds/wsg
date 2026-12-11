#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { FLAGS, GLOBAL, GROUPS, parse: parseFlags } = require(path.join(__dirname, 'flags.js'));

// The PreToolUse hook of the Claude Code wsg-advisor agent, run before every tool call: it keeps
// the advisor read-only for Bash and MCP tools, which `disallowedTools` cannot do, and blocks any
// tool not known to only read. Claude Code passes the call as JSON on
// stdin; exit 0 lets it run, exit 2 blocks it and shows stderr to the agent. Anything unexpected —
// bad JSON, an unknown tool, an exception — blocks: a guard that fails open guards nothing.
//
// Bash: one plain command, and an allowlist all the way down — the binary, the git subcommand and
// every option each takes. An option not in its table blocks, so does a shell operator or
// expansion character anywhere — quoted or not, but for the free-text values of `node <CLI> add`
// (QUOTABLE): telling a quoted `>` from a redirection is where a guard goes wrong. git runs only
// in the workspace and its sources. MCP: the tool's own name must say it reads (get, list,
// search…) and must not say it writes. A list, not a sandbox: the advisor can still read anything
// its tools reach.

// Blocked anywhere, quoted or not: ` $ and line breaks. `$` and a backtick because an expansion
// inside "…" is decided after this check. `{` and `}` are blocked outside quotes, where brace
// expansion can build an option (`-de{l,}ete`), and inside them too, but for the value of
// `node <CLI> add --branch-template` (`'alice/task/{slug}'`): see BRACES.
const ALWAYS = /[`$\n\r]/;
const BRACES = '{}';
// Blocked outside quotes: > < | ; & ( ) #. `#` because it starts a comment, and
// `wsg add x # --dry-run` would run without its `--dry-run`. Inside '…' or "…" they are literal to
// the shell, and only the --verify and --note values of `node <CLI> add` may hold them
// (`--verify "npm run lint && npm test"`); anywhere else a quoted one blocks too.
const QUOTABLE = '><|;&()#';
// A control character or a Unicode space, separator or format character anywhere: the shell and
// this guard could split such a command differently. Space and tab are the only blanks.
const BAD_CHARS = /[\x00-\x08\x0a-\x1f\x7f\p{Cc}\p{Cf}\p{Z}]/u;
const hasBadChars = (cmd) => [...cmd].some((c) => c !== ' ' && c !== '\t' && BAD_CHARS.test(c));
// The characters a shell may expand in a word: bash's * ? [, and zsh's ^ and ~ (EXTENDED_GLOB:
// `^x` is every file but x; `~` a home directory, or an exclusion inside a pattern).
const GLOB = '*?[^~';

// Splits as the shell would for a command with none of ALWAYS: blanks separate words, '…' is
// literal, "…" and a backslash escape. Each word also says whether it holds a glob character the
// shell would expand (`glob`), whether it starts with one (`lead`), and whether it holds a
// QUOTABLE character inside quotes (`quoted`). null for an unclosed quote; the array has
// `bare: true` when a QUOTABLE character stands outside quotes, escaped or not.
function splitWords(cmd) {
  const words = [];
  let cur = null;
  let quote = null;
  let bare = false;
  const start = () => { cur = { w: '', glob: false, lead: false, quoted: false, brace: false }; };
  const lit = (c) => { cur.w += c; };
  const inQuotes = (c) => {
    if (QUOTABLE.includes(c)) cur.quoted = true;
    if (BRACES.includes(c)) cur.brace = true;
    lit(c);
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else inQuotes(c);
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && i + 1 < cmd.length && '"\\'.includes(cmd[i + 1])) lit(cmd[++i]);
      else inQuotes(c);
    } else if (c === ' ' || c === '\t') {
      if (cur !== null) words.push(cur);
      cur = null;
    } else {
      if (cur === null) start();
      // A brace outside quotes, escaped or not, is blocked like a bare QUOTABLE character.
      if (QUOTABLE.includes(c) || BRACES.includes(c)) bare = true;
      if (c === "'" || c === '"') quote = c;
      else if (c === '\\') {
        if (i + 1 >= cmd.length) return null;
        if (QUOTABLE.includes(cmd[i + 1]) || BRACES.includes(cmd[i + 1])) bare = true;
        lit(cmd[++i]);
      } else {
        if (GLOB.includes(c)) {
          if (cur.w === '') cur.lead = true;
          cur.glob = true;
        }
        lit(c);
      }
    }
  }
  if (quote) return null;
  if (cur !== null) words.push(cur);
  if (bare) words.bare = true;
  return words;
}
const split = (cmd) => {
  const ws = splitWords(cmd);
  return ws && ws.map((x) => x.w);
};

// --- option tables
//
// A table: { short: { c: type }, long: { name: type }, num } with type
//   'b'  takes no value;
//   'v'  takes one: attached (`-n5`, `--max-count=5`) or as the next word, which must not start
//        with `-` — had the tool taken the option as 'b', that word would be an option to it;
//   'o'  takes one only attached (`-U3`, `--stat=50`), never the next word;
//   'l'  git's LASTARG_DEFAULT (`git branch --contains [<commit>]`): attached, or the next word
//        whatever it starts with, or none when it is the last word;
// 'v' is only for an option the tool requires a value of: had the tool taken the next word as an
// operand, the guard would have skipped the checks an operand gets. Where the tools disagree
// (BSD and GNU), 'o' or out of the table. And num: `-5` is a number option (head, git log). A
// long option matches only by its full name: git and GNU tools accept abbreviations (`--ext-d`),
// and an abbreviation of an allowed option could be one of a blocked one. A short cluster (`-uu`, `-C3`) is read char by char.
const t = (spec, num = false) => {
  const short = {};
  const long = {};
  for (const [type, names] of Object.entries(spec)) {
    for (const n of names.split(/\s+/).filter(Boolean)) {
      if (n.startsWith('--')) long[n.slice(2)] = type;
      else short[n.slice(1)] = type;
    }
  }
  return { short, long, num };
};
const merge = (...tables) => ({
  short: Object.assign({}, ...tables.map((x) => x.short)),
  long: Object.assign({}, ...tables.map((x) => x.long)),
  num: tables.some((x) => x.num),
});
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Reads words (from splitWords) against a table. { opts: [{ name, value }], operands: [word] }, or
// null when a word is not in the table. A word with a glob may only be an operand: as an option or
// a value, what the shell makes of it is not what was checked, and one glob can become several
// words and shift the rest.
function parseOpts(words, table) {
  const opts = [];
  const operands = [];
  const value = (i) => {
    const x = words[i];
    return x && !x.glob && !x.w.startsWith('-') ? x.w : null;
  };
  for (let i = 0; i < words.length; i++) {
    const x = words[i];
    const a = x.w;
    if (a === '--' && !x.glob) {
      operands.push(...words.slice(i + 1));
      break;
    }
    if (!a.startsWith('-') || a === '-') {
      operands.push(x);
      continue;
    }
    if (x.glob) return null;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const type = has(table.long, name) ? table.long[name] : null;
      if (!type) return null;
      if (eq > 0) {
        if (type === 'b') return null;
        opts.push({ name: `--${name}`, value: a.slice(eq + 1) });
      } else if (type === 'v') {
        const v = value(++i);
        if (v === null) return null;
        opts.push({ name: `--${name}`, value: v });
      } else if (type === 'l' && i + 1 < words.length) {
        if (words[++i].glob) return null;
        opts.push({ name: `--${name}`, value: words[i].w });
      } else opts.push({ name: `--${name}`, value: null });
      continue;
    }
    if (table.num && /^-\d+$/.test(a)) {
      opts.push({ name: '-NUM', value: a.slice(1) });
      continue;
    }
    for (let j = 1; j < a.length; j++) {
      const c = a[j];
      const type = has(table.short, c) ? table.short[c] : null;
      if (!type) return null;
      if (type === 'b') {
        opts.push({ name: `-${c}`, value: null });
        continue;
      }
      const rest = a.slice(j + 1);
      if (rest || type === 'o') opts.push({ name: `-${c}`, value: rest || null });
      else {
        const v = value(++i);
        if (v === null) return null;
        opts.push({ name: `-${c}`, value: v });
      }
      break;
    }
  }
  return { opts, operands };
}

// --- the readers
//
// None of their options runs a program or writes, so an operand glob may expand to any of them
// (`cat *` in a directory with a file named `-n`). A literal option still has to be in the table.
const READERS = {
  cat: t({ b: '-b -e -n -s -t -u -v -A -E -T --number --number-nonblank --squeeze-blank --show-all --show-ends --show-tabs --show-nonprinting' }),
  head: t({ b: '-q -v --quiet --silent --verbose', v: '-n -c --lines --bytes' }, true),
  // No -f or -F: following a file never ends, and the advisor would hang. GNU's obsolete form
  // follows too: `tail +1f x`, `tail -cf x` (TAIL_FOLLOW, checked on every word).
  tail: t({ b: '-q -v -r --quiet --silent --verbose', v: '-n -c --lines --bytes' }, true),
  wc: t({ b: '-l -w -c -m -L --lines --words --bytes --chars --max-line-length' }),
  // No -T: the full time in BSD ls, a tab size that takes a value in GNU ls.
  ls: t({
    b: '-a -A -b -B -c -C -d -f -F -g -G -h -H -i -k -l -L -m -n -o -p -q -r -R -s -S -t -u -U -v -x -1 -@ -e -O '
      + '--all --almost-all --human-readable --si --recursive --reverse --directory --classify --inode --size --numeric-uid-gid '
      + '--dereference --group-directories-first --full-time --no-group --literal --escape',
    o: '--color --sort --time --format --time-style --indicator-style --quoting-style',
  }),
  // No -z/-Z: BSD grep's -Z decompresses; -z is not needed.
  grep: t({
    b: '-r -R -n -i -y -l -L -c -w -x -F -E -G -P -v -o -h -H -s -q -I -a -U -b '
      + '--recursive --dereference-recursive --line-number --ignore-case --no-ignore-case --files-with-matches '
      + '--files-without-match --count --word-regexp --line-regexp --fixed-strings --extended-regexp --basic-regexp '
      + '--perl-regexp --invert-match --only-matching --no-filename --with-filename --no-messages --quiet --silent --text '
      + '--byte-offset --null --line-buffered',
    v: '-A -B -C -e -f -m --after-context --before-context --regexp --file --max-count --include --exclude '
      + '--exclude-dir --binary-files',
    // --context: optional in BSD grep, required in GNU grep.
    o: '--color --colour --context',
  }, true),
  pwd: t({ b: '-L -P' }),
  which: t({ b: '-a -s' }),
};

const TAIL_FOLLOW = /^[+-]\d*[bcl]?f$/;

function readerAllowed(name, words) {
  if (name === 'tail' && words.some((x) => TAIL_FOLLOW.test(x.w))) return false;
  const r = parseOpts(words, READERS[name]);
  if (!r) return false;
  if (name === 'pwd') return r.operands.length === 0;
  return true;
}

// --- rg
const RG = t({
  b: '-i -S -s -w -x -F -n -N -l -c -o -u -v -L -H -I -0 -P -U --ignore-case --smart-case --case-sensitive --word-regexp '
    + '--line-regexp --fixed-strings --line-number --no-line-number --files-with-matches --files-without-match --count '
    + '--count-matches --only-matching --unrestricted --invert-match --follow --with-filename --no-filename --null '
    + '--pcre2 --multiline --hidden --no-hidden --no-ignore --no-ignore-vcs --no-ignore-parent --no-ignore-dot '
    + '--no-ignore-global --ignore --files --json --no-json --column --no-column --heading --no-heading --trim '
    + '--no-config --stats --type-list --glob-case-insensitive --vimgrep --byte-offset --no-messages --quiet -q '
    + '--line-buffered --block-buffered --no-unicode --crlf --text -a --one-file-system --passthru',
  v: '-e -g -t -T -m -A -B -C -d -M -j -E --regexp --glob --iglob --type --type-not --max-count --after-context '
    + '--before-context --context --max-depth --max-columns --max-filesize --threads --sort --sortr --color --colors '
    + '--context-separator --field-match-separator --encoding --engine --replace -r',
});

// --- find: primaries, with the number of words each takes. `-depth` is left out: it takes an
// argument in BSD find and none in GNU find, so the word after it would be read two ways.
const FIND_LEAD = new Set(['-H', '-L', '-P', '-E', '-X', '-s', '-x']);
const FIND0 = new Set(['-print', '-print0', '-prune', '-empty', '-true', '-false', '-not', '-and', '-or', '-a', '-o', '!',
  '-xdev', '-mount', '-ls', '-quit', '-nouser', '-nogroup', '-readable', '-writable', '-executable', '-follow']);
const FIND1 = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-type',
  '-xtype', '-maxdepth', '-mindepth', '-size', '-mtime', '-mmin', '-atime', '-amin', '-ctime', '-cmin', '-newer', '-user',
  '-group', '-perm', '-links', '-inum', '-samefile', '-lname', '-ilname', '-uid', '-gid']);

function findAllowed(words) {
  let i = 0;
  while (i < words.length && FIND_LEAD.has(words[i].w) && !words[i].glob) i++;
  // Paths: up to the first word that starts the expression.
  for (; i < words.length && !words[i].w.startsWith('-') && words[i].w !== '!'; i++) {
    if (words[i].lead) return false;
  }
  for (; i < words.length; i++) {
    const x = words[i];
    if (x.glob) return false;
    if (FIND0.has(x.w)) continue;
    if (FIND1.has(x.w) || /^-newer[aBcmt][aBcmt]$/.test(x.w)) {
      const v = words[++i];
      if (!v || v.glob) return false;
      continue;
    }
    return false;
  }
  return true;
}

// --- git
//
// Global options: only where to run, no pager, no optional locks, no lazy fetch. Each subcommand
// has its table; --ext-diff and --textconv are in none (their --no- forms are), nor --output,
// --show-signature, -O, --exec or --upload-pack. What a repository's own config turns on by itself (core.fsmonitor, diff.external,
// a textconv driver, core.sshCommand) no option here can turn off, so git runs only in
// repositories the owner trusts: `-C` must name the workspace or one of its sources (see
// gitDirOk), and `git ls-remote <name>` only a remote that repository configures.
const DIFF = t({
  b: '-p -u -s -z -R -a -b -w -W -D --patch --no-patch --raw --patch-with-raw --patch-with-stat --numstat --shortstat '
    + '--summary --name-only --name-status --check --full-index --binary --find-copies-harder --irreversible-delete '
    + '--pickaxe-all --pickaxe-regex --no-relative --text --ignore-space-at-eol --ignore-space-change --ignore-all-space '
    + '--ignore-blank-lines --ignore-cr-at-eol --function-context --exit-code --quiet --no-ext-diff --no-textconv '
    + '--no-prefix --default-prefix --no-color --minimal --patience --histogram --compact-summary --no-renames '
    + '--indent-heuristic --no-indent-heuristic --no-color-moved --no-color-moved-ws --cached --staged --merge-base',
  v: '-S -G -I -l --diff-filter --src-prefix --dst-prefix --line-prefix --word-diff-regex --diff-algorithm '
    + '--anchored --output-indicator-new --output-indicator-old --output-indicator-context --inter-hunk-context '
    + '--ws-error-highlight --ignore-matching-lines --rotate-to --skip-to',
  o: '-U --unified -M -C -B --stat --dirstat --abbrev --break-rewrites --find-renames --find-copies --relative --color '
    + '--color-moved --color-moved-ws --color-words --word-diff --ignore-submodules --submodule',
});
const LOG = merge(DIFF, t({
  b: '-i -E -F -P -g -m -c -t --oneline --abbrev-commit --no-abbrev-commit --graph --no-decorate --all --first-parent '
    + '--no-merges --merges --all-match --invert-grep --regexp-ignore-case --extended-regexp --fixed-strings --perl-regexp '
    + '--basic-regexp --follow --reverse --topo-order --date-order --author-date-order --full-history --simplify-merges '
    + '--simplify-by-decoration --dense --sparse --left-right --left-only --right-only --cherry-pick --cherry-mark --cherry '
    + '--boundary --source --parents --children --no-notes --cc --combined-all-paths --mailmap --use-mailmap '
    + '--no-mailmap --no-use-mailmap --log-size --relative-date --walk-reflogs --reflog --no-expand-tabs --no-walk '
    + '--do-walk --show-linear-break --bisect --full-diff --clear-decorations --show-pulls --no-diff-merges',
  v: '-n -L --max-count --skip --since --after --until --before --author --committer --grep --grep-reflog --date '
    + '--glob --exclude --diff-merges --since-as-filter',
  o: '--min-parents --max-parents --encoding --format --pretty --decorate --decorate-refs --decorate-refs-exclude '
    + '--branches --tags --remotes --ancestry-path --notes --show-notes --expand-tabs',
}, true));
const GIT = {
  log: LOG,
  show: LOG,
  diff: DIFF,
  status: t({
    b: '-s -b -v -z --short --branch --long --verbose --no-column --ahead-behind --no-ahead-behind --renames --no-renames '
      + '--show-stash --null',
    o: '-u --porcelain --untracked-files --ignored --ignore-submodules --column --find-renames',
  }),
  'for-each-ref': t({
    b: '--shell --perl --python --tcl --ignore-case --omit-empty',
    v: '--format --sort --count --points-at --exclude',
    l: '--merged --no-merged --contains --no-contains',
  }),
  'symbolic-ref': t({ b: '-q --quiet --short' }),
  'ls-remote': t({ b: '-h -t -q --heads --tags --branches --refs --quiet --exit-code --get-url --symref', v: '--sort' }),
  blame: t({
    b: '-b -c -e -f -l -n -p -s -t -w --root --show-stats --porcelain --line-porcelain --incremental --show-name '
      + '--show-number --show-email --no-textconv --first-parent --color-lines --color-by-age --progress --no-progress --minimal',
    v: '-L -S --date --ignore-rev --ignore-revs-file --contents',
    o: '-M -C --abbrev --encoding',
  }),
  'rev-parse': t({
    b: '-q --quiet --verify --symbolic --symbolic-full-name --show-toplevel --show-prefix --show-cdup --git-dir '
      + '--git-common-dir --absolute-git-dir --is-inside-work-tree --is-inside-git-dir --is-bare-repository '
      + '--is-shallow-repository --show-superproject-working-tree --all --local-env-vars --revs-only --no-revs --flags '
      + '--no-flags --not --sq',
    v: '--git-path',
    o: '--since --until --after --before --abbrev-ref --short --branches --tags --remotes --glob --exclude '
      + '--show-object-format --path-format --disambiguate',
  }),
  'merge-base': t({ b: '-a --all --octopus --independent --is-ancestor --fork-point' }),
  'ls-files': t({
    b: '-c -d -m -o -i -s -u -k -z -t -v -f --cached --deleted --modified --others --ignored --stage --unmerged --killed '
      + '--directory --no-empty-directory --eol --exclude-standard --error-unmatch --full-name --recurse-submodules '
      + '--deduplicate --sparse --resolve-undo --debug',
    v: '-x -X --exclude --exclude-from --exclude-per-directory --with-tree --format',
    o: '--abbrev',
  }),
  // No -O/--open-files-in-pager: it runs a pager of its choice.
  grep: t({
    b: '-n -i -I -w -v -l -L -c -h -H -E -G -F -P -p -W -r -o -q -z -a --line-number --ignore-case --word-regexp '
      + '--invert-match --files-with-matches --name-only --files-without-match --count --full-name --extended-regexp '
      + '--basic-regexp --fixed-strings --perl-regexp --show-function --function-context --recursive --no-recursive --cached '
      + '--untracked --no-index --exclude-standard --no-exclude-standard --recurse-submodules --column --only-matching '
      + '--quiet --null --break --heading --all-match --no-color --text --no-textconv --and --or --not',
    v: '-e -f -A -B -C -m --after-context --before-context --context --max-depth --threads --max-count',
    o: '--color',
  }, true),
  // The listing forms only; -l is not there: in an older git it was --create-reflog.
  branch: t({
    b: '-v -a -r -i --list --all --remotes --show-current --no-color --no-column --ignore-case --no-abbrev --omit-empty --verbose',
    v: '--format --sort --points-at',
    l: '--contains --no-contains --merged --no-merged',
    o: '--color --column --abbrev',
  }),
};
// What verifies a signature runs gpg: %G… in a pretty format, %(signature…) or %(*signature…) in
// a ref one, and a sort key that names it (`--sort=signature`, `-v:*signature:grade`). Only the
// values of --format, --pretty and --sort are checked: `git log -S%G` searches for text.
const SIGNS = /%G|%\(\*?signature/i;
const FORMATS = new Set(['--format', '--pretty']);
const signs = (o) => o.value !== null
  && ((FORMATS.has(o.name) && SIGNS.test(o.value)) || (o.name === '--sort' && /signature/i.test(o.value)));
// --diff-merges: not remerge (r), which merges again, as --remerge-diff does; that is not in the
// table either.
const DIFF_MERGES = new Set(['off', 'none', '1', 'first-parent', 'separate', 'm', 'on', 'c', 'combined', 'cc', 'dense-combined']);
// Each makes `git branch` list, whatever else it is given: a word that is not an option is then a
// pattern, never a branch to create (`git branch --merged main x`). -v does not: `git branch -v x`
// creates x.
const BRANCH_LISTS = ['--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at'];

// --- where git may run
//
// `git -C <dir>` reads <dir>'s repository config, and that config can run a program
// (core.fsmonitor on `git status`): a crafted directory anywhere on disk is enough. So -C names
// only the workspace or one of its sources (the `path` of each in .claude/wsg.json), or a
// directory under one, compared after realpath. The workspace is the nearest directory at or above
// the hook input's `cwd` that holds .claude/wsg.json; with none, no -C at all. A git command
// without -C runs where the session is, as before.
const STATE = path.join('.claude', 'wsg.json');
const real = (p) => {
  try { return fs.realpathSync(p); } catch { return null; }
};
const isDir = (p) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
const isFile = (p) => {
  try { return fs.statSync(p).isFile(); } catch { return false; }
};
const within = (p, root) => {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

// { ws, roots: [realpath] } or null.
function workspaceOf(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  let dir = real(cwd);
  while (dir) {
    if (isFile(path.join(dir, STATE))) break;
    const up = path.dirname(dir);
    dir = up === dir ? null : up;
  }
  if (!dir) return null;
  const roots = [dir];
  let state = null;
  try { state = JSON.parse(fs.readFileSync(path.join(dir, STATE), 'utf8')); } catch { /* the workspace alone */ }
  const sources = state && Array.isArray(state.sources) ? state.sources : [];
  for (const s of sources) {
    const p = s && typeof s.path === 'string' && path.isAbsolute(s.path) ? real(s.path) : null;
    if (p && !roots.includes(p)) roots.push(p);
  }
  return { ws: dir, roots };
}

// A directory git would take for a bare repository: HEAD, objects/ and refs/.
const bareLike = (d) => isFile(path.join(d, 'HEAD')) && isDir(path.join(d, 'objects')) && isDir(path.join(d, 'refs'));

// Whether git may run in `dir` (absolute): under an allowed root, and no bare repository between
// it and that root. A source's files can hold one — a committed directory with HEAD, objects/,
// refs/ and a config of its own — and git would take it for the repository.
function gitDirOk(dir, roots) {
  const p = real(dir);
  if (!p || !isDir(p)) return false;
  const root = roots.find((r) => within(p, r));
  if (!root) return false;
  for (let d = p; d !== root; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (bareLike(d)) return false;
  }
  return true;
}

// The remotes the repository git finds from `dir` configures: [remote "<name>"] sections with a
// url, in the config of its common git dir. Includes and the worktree config are not read: a
// remote only they define is blocked, never let through.
function remotesOf(dir) {
  let gitDir = null;
  for (let d = real(dir); d; d = path.dirname(d) === d ? null : path.dirname(d)) {
    const dot = path.join(d, '.git');
    if (isDir(dot)) gitDir = dot;
    else if (isFile(dot)) {
      const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
      gitDir = m ? path.resolve(d, m[1].trim()) : null;
    } else if (bareLike(d)) gitDir = d;
    else continue;
    break;
  }
  if (!gitDir) return new Set();
  let common = gitDir;
  try { common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch { /* not a worktree */ }
  let text = '';
  try { text = fs.readFileSync(path.join(common, 'config'), 'utf8'); } catch { return new Set(); }
  const names = new Set();
  let section = null;
  for (const line of text.split('\n')) {
    const head = /^\s*\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]\s*(?:[#;].*)?$/.exec(line);
    if (head) {
      section = head[1].toLowerCase() === 'remote' && head[2] !== undefined ? head[2] : null;
      continue;
    }
    if (section !== null && /^\s*url\s*=/i.test(line)) names.add(section);
  }
  return names;
}

const GIT_GLOBAL = new Set(['-P', '--no-pager', '--no-optional-locks', '--no-lazy-fetch']);

function gitAllowed(words, ctx) {
  // Global options, up to the subcommand, in any order. `dir`: where git runs, -C after -C taken
  // from the last. --no-optional-locks and --no-lazy-fetch are allowed, not required: the guide
  // tells the advisor to use them.
  let i = 0;
  let dir = ctx.cwd;
  while (i < words.length && words[i].w.startsWith('-')) {
    const x = words[i];
    if (x.glob) return false;
    if (x.w === '-C') {
      const v = words[i + 1];
      if (!v || v.glob || !v.w) return false;
      const ws = ctx.workspace();
      const roots = ws ? ws.roots : [];
      dir = path.isAbsolute(v.w) ? v.w : dir && path.resolve(dir, v.w);
      if (!ws || !dir || !gitDirOk(dir, roots)) {
        ctx.hint = ws
          ? `git -C only in the workspace and its sources: ${roots.join(', ')}.`
          : 'git -C needs a workspace: none at or above the session directory.';
        return false;
      }
      i += 2;
    } else if (GIT_GLOBAL.has(x.w)) i += 1;
    else return false;
  }
  const subWord = words[i];
  if (!subWord || subWord.glob || !has(GIT, subWord.w)) return false;
  const sub = subWord.w;
  const r = parseOpts(words.slice(i + 1), GIT[sub]);
  if (!r) return false;
  if (r.opts.some(signs)) return false;
  if (r.opts.some((o) => o.name === '--diff-merges' && !DIFF_MERGES.has(o.value))) return false;
  // An operand glob may not start the word: it could expand to an option.
  if (r.operands.some((x) => x.lead)) return false;
  const names = new Set(r.opts.map((o) => o.name));
  // `git branch x` creates: a word that is not an option only as a pattern of a listing.
  if (sub === 'branch') return r.operands.length === 0 || BRANCH_LISTS.some((n) => names.has(n));
  // Reading a symref takes one name; two would write it.
  if (sub === 'symbolic-ref') return r.operands.length === 1;
  // The repository, if named, is `.` or a remote the repository configures: a URL, a path or
  // `<transport>::` would let git run a transport of the caller's choice, and a name that is no
  // remote is a path to git — a directory of that name, with its own config.
  if (sub === 'ls-remote') {
    const repo = r.operands[0];
    if (!repo || repo.w === '.') return true;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo.w) || !dir) return false;
    if (remotesOf(dir).has(repo.w)) return true;
    ctx.hint = `git ls-remote takes only a remote the repository configures; ${repo.w} is none.`;
    return false;
  }
  return true;
}

// --- wsg: only this package's CLI, by its absolute path, with node and no node option. `wsg` on
// PATH or `npx` could be any wsg; another script is not wsg at all.
const WSG_CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');

// guide takes at most a topic, check at most a path and its flags (--json: it only reads), list,
// context list and mcp list only their flags (they only read), next an epic and its flags (it only reads), status, describe and
// wave a task alone (they print), the global flags stand alone. add, remove, new, archive, unarchive, reorder, hide, move,
// promote, upgrade, block, unblock, start, close, status with a status to set and wave with a wave to set are parsed as the CLI parses
// them (lib/flags.js): the guard and wsg must agree on what `--dry-run` is, or `--note --dry-run`
// passes here and runs for real there. Allowed only when the parse succeeds — no unknown flag, no
// extra path — and `--dry-run` is set, with or without --json; after `--` it would be a path, and
// the parse never sets it.
function guideAllowed(rest) {
  return rest.length === 0 || (rest.length === 1 && /^[a-z]+$/.test(rest[0]));
}

const helpTopic = (c) => has(FLAGS, c) || GROUPS.includes(c) || c === '--check';

function wsgAllowed(args) {
  const [sub, ...rest] = args;
  if (GLOBAL.includes(sub)) return rest.length === 0;
  // A command's help only prints: `help`, `help <command>`, `<command> --help` alone.
  if (sub === 'help') {
    return rest.length === 0 || (rest.length === 1 && helpTopic(rest[0]))
      || (rest.length === 2 && GROUPS.includes(rest[0]) && has(FLAGS, `${rest[0]} ${rest[1]}`));
  }
  if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h') && helpTopic(sub)) return true;
  // A two-word command: only `context list` and `mcp list` read; their help prints. The rest write
  // the epic and every task of it, or install an app (`studio install`, whose dry run goes to the
  // network) — not even a dry run: the advisor has nothing to plan there.
  if (GROUPS.includes(sub)) {
    const [verb, ...more] = rest;
    if (!has(FLAGS, `${sub} ${verb}`)) return false;
    if (more.length === 1 && (more[0] === '--help' || more[0] === '-h')) return true;
    return verb === 'list' && !parseFlags(more, FLAGS[`${sub} list`], 0).error;
  }
  if (sub === 'guide') return guideAllowed(rest);
  if (sub === 'check') return !parseFlags(rest, FLAGS.check, 1).error;
  if (sub === 'list') return !parseFlags(rest, FLAGS.list, 0).error;
  // next only reads the queue of an epic.
  if (sub === 'next') return !parseFlags(rest, FLAGS.next, 1).error;
  // status with the task alone only prints it; with a status to set, and close, only a dry run.
  if (sub === 'status') {
    const r = parseFlags(rest, FLAGS.status, 2);
    return !r.error && r.pos.length >= 1 && (r.pos.length === 1 || r.flags['--dry-run'] === true);
  }
  // describe with the task alone only prints the description; setting or clearing it, only a dry run.
  if (sub === 'describe') {
    const r = parseFlags(rest, FLAGS.describe, 1);
    const writes = ['--text', '--from', '--clear'].some((f) => r.flags && r.flags[f] !== undefined);
    return !r.error && r.pos.length === 1 && (!writes || r.flags['--dry-run'] === true);
  }
  // wave with the task alone only prints it; with a value or --from-title, only a dry run.
  if (sub === 'wave') {
    const r = parseFlags(rest, FLAGS.wave, 2);
    if (r.error || !r.pos.length) return false;
    if (r.flags['--from-title'] && r.pos.length !== 1) return false;
    const writes = r.pos.length === 2 || r.flags['--from-title'];
    return !writes || r.flags['--dry-run'] === true;
  }
  // title with the task alone only prints it; with a new title, only a dry run.
  if (sub === 'title') {
    const r = parseFlags(rest, FLAGS.title, 2);
    if (r.error || !r.pos.length) return false;
    return r.pos.length === 1 || r.flags['--dry-run'] === true;
  }
  if (sub === 'close') {
    const r = parseFlags(rest, FLAGS.close, 1);
    return !r.error && r.pos.length === 1 && r.flags['--dry-run'] === true;
  }
  if (['add', 'remove', 'new', 'archive', 'unarchive', 'reorder', 'hide', 'move', 'promote', 'upgrade', 'block', 'unblock', 'start', 'codes'].includes(sub)) {
    const r = parseFlags(rest, FLAGS[sub], 1);
    return !r.error && r.flags['--dry-run'] === true;
  }
  return false;
}

// For each argument of `add` that is a flag's value, that flag — read as lib/flags.js reads it.
function valuesOf(args, spec) {
  const of = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (!a.startsWith('-') || a === '-') continue;
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (!has(spec, name)) return of;
    if (spec[name] === 'value') of[eq > 0 ? i : ++i] = name;
  }
  return of;
}
// The only values that may hold a quoted QUOTABLE character: a verification command, a note.
const FREE_TEXT = new Set(['--verify', '--note']);
// The only value that may hold a quoted brace: an epic's branch template, `{slug}` and `{ticket}`.
const BRACED = new Set(['--branch-template']);

function nodeAllowed(words) {
  const [cli, ...rest] = words;
  if (!cli || cli.glob || cli.w !== WSG_CLI) return false;
  // A glob in an argument could be a flag or a second path once expanded.
  if (rest.some((x) => x.glob)) return false;
  const args = rest.map((x) => x.w);
  if (rest.some((x) => x.quoted || x.brace)) {
    if (args[0] !== 'add') return false;
    const of = valuesOf(args.slice(1), FLAGS.add);
    if (rest.slice(1).some((x, i) => x.quoted && !FREE_TEXT.has(of[i]))) return false;
    if (rest.slice(1).some((x, i) => x.brace && !BRACED.has(of[i]))) return false;
  }
  return wsgAllowed(args);
}

function commandAllowed(words) {
  const [v, ...names] = words;
  return !!v && v.w === '-v' && !v.glob && names.length > 0 && names.every((x) => !x.glob && !x.w.startsWith('-'));
}

// ctx: { cwd } from the hook input; gitAllowed adds `hint`, a line for the block reason.
function bashAllowed(cmd, ctx = {}) {
  if (typeof cmd !== 'string' || ALWAYS.test(cmd) || hasBadChars(cmd)) return false;
  const words = splitWords(cmd.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (!words || words.bare || !words.length || words[0].glob) return false;
  const [first, ...args] = words;
  const name = first.w;
  if (name === 'node') return nodeAllowed(args);
  if (words.some((x) => x.quoted || x.brace)) return false;
  if (has(READERS, name)) return readerAllowed(name, args);
  // Not a reader: no glob at the start of any word, where it could expand to an option.
  if (args.some((x) => x.lead)) return false;
  if (name === 'rg') {
    const r = parseOpts(args, RG);
    return !!r;
  }
  if (name === 'find') return findAllowed(args);
  if (name === 'command') return commandAllowed(args);
  if (name === 'git') {
    let ws;
    const c = { cwd: ctx.cwd, workspace: () => (ws === undefined ? (ws = workspaceOf(ctx.cwd)) : ws) };
    const ok = gitAllowed(args, c);
    if (c.hint) ctx.hint = c.hint;
    return ok;
  }
  return false;
}

// --- MCP
//
// The name after mcp__<server>__ in words: get_issue, listMergeRequests, search-pages are split on
// _, -, __ and camelCase (`getHTTPStatus`: get, http, status), lower case. Then:
// - no word anywhere a write verb or a conjunction (and, or, then): find_replace_text,
//   get_and_archive and mark_as_read write;
// - no query language (sql, graphql, cypher, sparql, spl, splunk, any word ending in `ql`: yql,
//   kql, jql, cql, promql…) — read-only in practice, blocked all the same;
// - `query` only as the read verb, followed by what is queried: not with nothing after it but RAW
//   words (`query`, `query_raw`), not with a DATA word anywhere (`query_database`, `query_table`),
//   and not anywhere else in the name (`read_query`, `run_query`). Each runs a query the caller
//   wrote;
// - the first word is a read verb, or the second after a prefix — in a name of three words or more,
//   a first word that is a word of the server's name (`wiki_get_page` on a wiki server) or one of
//   PREFIXES (`sh_list_x`);
// - or `git` and a git command that only reads (GIT_READS: git_log, git_diff_staged), but never
//   fetch, filter or read after it (`git fetch`, `filter-branch`, `read-tree` write);
// - or, with no verb at all, two words at most ending in a READ_NOUNS one, the first a prefix
//   (user_info, sh_metric, directory_tree).
// A verb the lists miss is no prefix unless the server is named after it: `sort_list_items` and
// `nuke_search_x` block. False blocks are fine, false allows not.
const words = (name) => name
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
  .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
  .split(/[_-]+/)
  .filter(Boolean)
  .map((w) => w.toLowerCase());
const READ_VERBS = new Set(['get', 'list', 'search', 'fetch', 'find', 'read', 'query', 'view', 'describe', 'show', 'lookup',
  'count', 'filter']);
const WRITE_VERBS = new Set([
  'create', 'update', 'delete', 'remove', 'add', 'set', 'send', 'post', 'put', 'patch', 'generate', 'export', 'login', 'auth',
  'transition', 'assign', 'upload', 'move', 'copy', 'write', 'edit', 'comment', 'reply', 'publish', 'run', 'execute', 'trigger',
  'approve', 'reject', 'merge', 'replace', 'mark', 'toggle', 'archive', 'insert', 'upsert', 'purge', 'import', 'save', 'download',
  'install', 'apply', 'complete', 'rename', 'clear', 'submit', 'cancel', 'schedule', 'invalidate', 'reload', 'enable', 'disable',
  'lock', 'unlock', 'link', 'unlink', 'inject', 'open', 'close', 'resolve', 'reopen', 'start', 'stop', 'restart', 'kill', 'sync',
  'refresh', 'reset', 'revert', 'commit', 'push',
  'trash', 'untrash', 'label', 'unlabel', 'spam', 'respond', 'join', 'leave', 'flush', 'unsubscribe', 'subscribe', 'invite',
  'share', 'grant', 'revoke', 'deploy', 'restore', 'register', 'bind', 'attach', 'detach', 'clone', 'group', 'ungroup', 'swap',
  'resize', 'rotate', 'reorder', 'reparent', 'reschedule', 'uncomplete', 'draft', 'modify', 'change', 'quit', 'uninstall',
  'navigate', 'switch', 'drop', 'truncate', 'destroy', 'terminate', 'prune', 'compose', 'forward', 'mutation', 'mutate', 'pin',
  'unpin', 'star', 'react', 'mute', 'book', 'answer', 'and', 'or', 'then',
  'rebuild', 'reindex', 'unfollow', 'unblock', 'increment', 'decrement', 'wipe', 'initialize', 'ingest', 'retry', 'rerun', 'rollback', 'release', 'promote', 'demote', 'upgrade', 'ban', 'kick', 'accept',
  'decline', 'confirm', 'dismiss', 'snooze', 'acknowledge', 'escalate', 'invoke', 'exec', 'eval', 'spawn', 'provision',
  'rebase', 'squash', 'unlike', 'bookmark', 'unwatch', 'erase', 'reassign', 'untag', 'migrate', 'unmount',
  // A queue or a key store: taking an item removes it (get_del, queue_pop).
  'del', 'rm', 'pop', 'ack', 'consume', 'claim', 'dequeue',
]);
// Verbs that are also nouns: harmless after a read verb (list_tag_values, get_build_log), but never
// a prefix, so that tag_search_results or report_status is not read as one.
const NOT_PREFIX = new Set(['tag', 'report', 'build', 'block', 'follow', 'notify', 'fork', 'make', 'init', 'process', 'handle',
  'convert', 'transform', 'seed', 'fill', 'mount', 'watch', 'like', 'vote', 'release', 'scale', 'launch', 'mention', 'index']);
const READ_NOUNS = new Set(['info', 'stat', 'stats', 'metric', 'metrics', 'status', 'overview', 'history', 'details', 'tree']);
// resolve_library_id and resolve-message-url look a name up; resolve_discussion closes a thread.
// Only the word right after `resolve` decides.
const LOOKUP = new Set(['id', 'ids', 'url', 'urls', 'uri', 'link', 'links', 'library', 'name', 'names']);
const QUERY_LANG = /sql|graphql|cypher|sparql|gql/;
// Query languages that are whole words only: `spl` is also in display and split.
const QUERY_WORDS = new Set(['spl', 'splunk']);
// With `query`: a store the caller's query runs against.
const DATA = new Set(['db', 'dbs', 'database', 'databases', 'table', 'tables', 'data', 'sql']);
// After `git`, the git commands that only read; fetch, filter and read are read verbs elsewhere,
// but `git fetch`, `git filter-branch` and `git read-tree` write.
const GIT_READS = new Set(['log', 'show', 'diff', 'status', 'blame']);
const GIT_WRITES = new Set(['fetch', 'filter', 'read']);
const RAW = new Set(['raw', 'direct', 'native', 'statement', 'statements', 'expression', 'expr', 'string', 'text', 'dsl',
  'lang', 'language', 'script', 'code']);
// Generic words a tool name may start with before its verb, whatever the server is called. Nouns
// only: a word that could be a verb is never one.
const PREFIXES = new Set(['sh', 'wiki', 'chat', 'vcs', 'db', 'ci', 'cloud', 'user', 'key', 'repo', 'doc', 'docs', 'mail', 'kb',
  'git', 'api', 'org', 'team', 'project', 'file', 'files', 'web', 'directory', 'dir']);

function mcpAllowed(tool) {
  if (typeof tool !== 'string' || !/^mcp__[A-Za-z0-9_-]+$/.test(tool)) return false;
  const parts = tool.split('__');
  if (parts.length < 3 || parts[0] !== 'mcp' || !parts[1] || parts.slice(2).some((p) => !p)) return false;
  const server = new Set(words(parts[1]));
  const rest = parts.slice(2).join('_');
  if (QUERY_LANG.test(rest.toLowerCase())) return false;
  const ws = words(rest)
    // "merge request" is a thing, not the act of merging: list_merge_requests only reads.
    .filter((w, i, all) => !(w === 'merge' && /^requests?$/.test(all[i + 1] || '')))
    .map((w, i, all) => (w === 'resolve' && LOOKUP.has(all[i + 1]) ? 'lookup' : w));
  if (!ws.length || ws.some((w) => WRITE_VERBS.has(w))) return false;
  if (ws.some((w) => w.endsWith('ql') || QUERY_WORDS.has(w))) return false;
  if (ws[0] === 'git' && GIT_WRITES.has(ws[1])) return false;
  const ofServer = (w) => server.has(w) || server.has(`${w}s`) || (w.endsWith('s') && server.has(w.slice(0, -1)));
  const prefix = (w) => !READ_VERBS.has(w) && !READ_NOUNS.has(w) && !NOT_PREFIX.has(w) && (ofServer(w) || PREFIXES.has(w));
  let verb = -1;
  if (READ_VERBS.has(ws[0])) verb = 0;
  else if (ws.length >= 3 && prefix(ws[0]) && READ_VERBS.has(ws[1])) verb = 1;
  else if (ws[0] === 'git' && GIT_READS.has(ws[1])) verb = 1;
  if (ws.some((w, i) => w === 'query' && i !== verb)) return false;
  if (verb >= 0) {
    // `query` with nothing after it but RAW words is a query language of its own: mcp__db__query,
    // query_raw; with a DATA word, a query against a store: query_database.
    if (ws[verb] !== 'query') return true;
    const rest = ws.slice(verb + 1);
    return !rest.every((w) => RAW.has(w)) && !rest.some((w) => DATA.has(w));
  }
  const last = ws[ws.length - 1];
  if (!READ_NOUNS.has(last)) return false;
  return ws.length === 1 || (ws.length === 2 && prefix(ws[0]));
}

// The hook matches every tool ("*"): what is not Bash, MCP or one of these blocks — Agent (a
// subagent with write tools), Monitor (a shell), EnterWorktree, a cron, a workflow, and any tool
// Claude Code adds later. WebFetch and WebSearch stay on purpose, the owner's decision: the
// advisor needs data from the internet. That a fetch sends nothing it read is a rule of the agent
// file, not a check; do not propose closing them. SubagentHandback is how a backgrounded advisor
// returns its report to the caller: blocked, the report never arrives.
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'ToolSearch', 'ListMcpResourcesTool', 'ReadMcpResourceTool',
  'SubagentHandback']);

// { allow: true } or { allow: false, reason }.
// The hook input's cwd: where the session runs, and where the workspace for `git -C` is looked up.
function decide(input) {
  if (!input || typeof input !== 'object') return { allow: false, reason: 'wsg-advisor guard: no tool call in the hook input' };
  const tool = input.tool_name;
  if (READ_TOOLS.has(tool)) return { allow: true };
  if (tool === 'Bash') {
    const cmd = input.tool_input && input.tool_input.command;
    const ctx = { cwd: input.cwd };
    if (bashAllowed(cmd, ctx)) return { allow: true };
    const shown = typeof cmd === 'string' ? JSON.stringify(cmd.replace(/^[ \t]+/, '').split('\n')[0].slice(0, 120)).slice(1, -1) : String(cmd);
    const hints = [ctx.hint];
    if (typeof cmd === 'string' && cmd.includes('(')) {
      hints.push('Branches by date without a format: git for-each-ref --sort=-committerdate refs/heads or git branch -v --sort=-committerdate.');
    }
    return {
      allow: false,
      reason: `wsg-advisor is read-only: ${shown} is not on its list. One plain read command at a time, with options from `
        + 'its list: no pipes, redirection, ;, && or $; git -C <path> instead of cd; wsg only as node "<path>" from the agent file.'
        + hints.filter(Boolean).map((h) => ` ${h}`).join(''),
    };
  }
  if (typeof tool === 'string' && tool.startsWith('mcp__')) {
    if (mcpAllowed(tool)) return { allow: true };
    return { allow: false, reason: `wsg-advisor is read-only: ${tool} is not a tool that only reads (get, list, search, fetch, find…).` };
  }
  return { allow: false, reason: `wsg-advisor is read-only: ${tool} is not one of its tools (Read, Grep, Glob, WebFetch, WebSearch, read-only Bash and MCP).` };
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    let r;
    try {
      r = decide(JSON.parse(raw));
    } catch (e) {
      r = { allow: false, reason: `wsg-advisor guard: unreadable hook input (${e.message})` };
    }
    if (r.allow) process.exit(0);
    process.stderr.write(`${r.reason}\n`);
    process.exit(2);
  });
}

if (require.main === module) {
  // Node exits 1 on an uncaught error, and 1 does not block.
  process.on('uncaughtException', (e) => {
    process.stderr.write(`wsg-advisor guard: ${e.message}\n`);
    process.exit(2);
  });
  try {
    main();
  } catch (e) {
    process.stderr.write(`wsg-advisor guard: ${e.message}\n`);
    process.exit(2);
  }
}

module.exports = { decide, split, splitWords, bashAllowed, mcpAllowed, workspaceOf, WSG_CLI };
