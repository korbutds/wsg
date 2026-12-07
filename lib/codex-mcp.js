'use strict';

// `wsg mcp` for Codex: an epic's MCP servers rendered into <ws>/.codex/config.toml of the epic and
// of each of its tasks. Codex reads a project's .codex/config.toml only in a folder it trusts, and
// without a git root only the cwd's own file counts: every workspace gets the full block. The file
// is the owner's; wsg writes only between its markers:
//
//   # wsg:mcp
//   [mcp_servers.<name>]
//   ...
//   # /wsg:mcp
//
// Outside them not a byte changes. A global Codex server the epic turns off is written as
// [mcp_servers.<name>] enabled = false — only for a name $CODEX_HOME/config.toml defines: such an
// entry for a name Codex does not know makes Codex refuse the whole config ("invalid transport").
// Secrets only by name: env_vars and bearer_token_env_var, which Codex reads from its environment.
// No TOML parser (wsg has no runtime dependencies): a line scanner, best effort, reads the headers
// and keys that name servers; it never reads values.

const fs = require('node:fs');
const path = require('node:path');
const { t } = require('./i18n');

const CODEX_CONFIG = path.join('.codex', 'config.toml');
const BEGIN = '# wsg:mcp';
const END = '# /wsg:mcp';
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// --- TOML out

// A TOML basic string.
function tomlString(s) {
  let out = '"';
  for (const c of String(s)) {
    const code = c.codePointAt(0);
    if (c === '"') out += '\\"';
    else if (c === '\\') out += '\\\\';
    else if (c === '\n') out += '\\n';
    else if (c === '\t') out += '\\t';
    else if (c === '\r') out += '\\r';
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += c;
  }
  return `${out}"`;
}
// A key: bare when TOML takes it bare, else quoted.
const tomlKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k));
const tomlArray = (list) => `[${list.map(tomlString).join(', ')}]`;

// An env entry Codex can't give as Claude Code does: a literal with ${...} in it, which Claude Code
// expands and Codex would pass as it is (NAME=${OTHER}, a rename). NAME=${NAME} is a plain forward.
const expands = (e) => hasOwn(e, 'value') && e.value.includes('${') && e.value !== `\${${e.name}}`;
// The same in a command, an argument or a URL: Claude Code expands ${VAR} there, Codex does not.
const hasRef = (v) => typeof v === 'string' && v.includes('${');
// Why a server can't go to Codex as it is, or null: { env: name } — a variable that takes another
// one's value; { where: 'command' | 'args' | 'url' } — ${...} there.
function codexBlocker(s) {
  if (s.transport === 'http') return hasRef(s.url) ? { where: 'url' } : null;
  const e = s.env.find(expands);
  if (e) return { env: e.name };
  if (hasRef(s.command)) return { where: 'command' };
  if (s.args.some(hasRef)) return { where: 'args' };
  return null;
}
const codexReady = (s) => !codexBlocker(s);
// A variable forwarded from the environment: by name, or NAME=${NAME}.
const forwarded = (e) => !hasOwn(e, 'value') || e.value === `\${${e.name}}`;

// The lines of one server.
function serverLines(s) {
  const head = `[mcp_servers.${tomlKey(s.name)}]`;
  if (s.transport === 'http') {
    return [head, `url = ${tomlString(s.url)}`, ...(s.bearerEnv ? [`bearer_token_env_var = ${tomlString(s.bearerEnv)}`] : [])];
  }
  const vars = s.env.filter(forwarded).map((e) => e.name);
  const literals = s.env.filter((e) => !forwarded(e));
  return [
    head,
    `command = ${tomlString(s.command)}`,
    ...(s.args.length ? [`args = ${tomlArray(s.args)}`] : []),
    ...(vars.length ? [`env_vars = ${tomlArray(vars)}`] : []),
    ...(literals.length ? ['', `[mcp_servers.${tomlKey(s.name)}.env]`, ...literals.map((e) => `${tomlKey(e.name)} = ${tomlString(e.value)}`)] : []),
  ];
}

// What an epic's MCP state renders for Codex: { servers, disabled, clashes } — the servers for
// codex, the names it turns off that the Codex config defines now (global: their names), and the
// names of the epic's servers left out because the Codex config defines them too: Codex merges two
// tables by one name key by key, which may leave it unable to start the server or at all. Never an
// entry for a name Codex does not know.
function codexWanted(mcp, global) {
  if (!mcp) return { servers: [], disabled: [], clashes: [] };
  const known = new Set(global);
  const mine = mcp.servers.filter((s) => s.agents.includes('codex') && codexReady(s));
  return {
    servers: mine.filter((s) => !known.has(s.name)),
    disabled: (mcp.disabled.codex || []).filter((n) => known.has(n)),
    clashes: mine.filter((s) => known.has(s.name)).map((s) => s.name),
  };
}
// Whether the epic's state has anything for Codex that needs the Codex config read.
const needsGlobal = (mcp) => !!mcp && (mcp.servers.some((s) => s.agents.includes('codex')) || !!(mcp.disabled.codex && mcp.disabled.codex.length));

// The block between the markers, markers included: [] when there is nothing to render.
function blockLines(wanted) {
  if (!wanted.servers.length && !wanted.disabled.length) return [];
  const out = [BEGIN, '# The epic\'s MCP servers for Codex, rendered by wsg (wsg mcp): edits between the markers are overwritten.'];
  for (const s of wanted.servers) out.push('', ...serverLines(s));
  for (const n of wanted.disabled) out.push('', `[mcp_servers.${tomlKey(n)}]`, 'enabled = false');
  out.push(END);
  return out;
}

// --- TOML in: the line scanner

// A dotted key at the start of s: { segs, rest } or null. Bare, "basic" and 'literal' parts.
function dottedKey(s) {
  const segs = [];
  let i = 0;
  const ws = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
  for (;;) {
    ws();
    if (s[i] === '"') {
      let v = '';
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) {
          const e = s[i + 1];
          if (e === 'u' || e === 'U') {
            const n = e === 'u' ? 4 : 8;
            const hex = s.slice(i + 2, i + 2 + n);
            const code = /^[0-9A-Fa-f]+$/.test(hex) && hex.length === n ? parseInt(hex, 16) : -1;
            // Not a Unicode scalar value: TOML refuses it, so the key reads as no key at all.
            if (code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
            v += String.fromCodePoint(code);
            i += 2 + n;
            continue;
          }
          v += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] || e;
          i += 2;
          continue;
        }
        v += s[i++];
      }
      if (s[i] !== '"') return null;
      i++;
      segs.push(v);
    } else if (s[i] === '\'') {
      const end = s.indexOf('\'', i + 1);
      if (end < 0) return null;
      segs.push(s.slice(i + 1, end));
      i = end + 1;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i));
      if (!m) return null;
      segs.push(m[0]);
      i += m[0].length;
    }
    ws();
    if (s[i] !== '.') return { segs, rest: s.slice(i) };
    i++;
  }
}

// How a value's text changes the scanner's state: the open brackets ([ and {) outside strings, and
// a multi-line string left open (""" or '''), or null.
function scanValue(s, depth, open) {
  let i = 0;
  while (i < s.length) {
    if (open) {
      const end = s.indexOf(open, i);
      if (end < 0) return { depth, open };
      i = end + 3;
      // """"" closes with the quotes before it as content: skip the extra ones.
      while (s[i] === open[0]) i++;
      open = null;
      continue;
    }
    const c = s[i];
    if (c === '#') break;
    if (s.startsWith('"""', i) || s.startsWith('\'\'\'', i)) { open = s.slice(i, i + 3); i += 3; continue; }
    if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    if (c === '\'') {
      const end = s.indexOf('\'', i + 1);
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && depth > 0) depth--;
    i++;
  }
  return { depth, open };
}

// What a TOML text says about MCP servers: { names, opens, envOpens, inline, keyLines }.
// - names: Map(name -> { url }) — the servers it defines, as the global Codex config is read: a name
//   counts only with a key of its own table ([mcp_servers.NAME] with keys under it,
//   mcp_servers.NAME.KEY = ..., NAME = { ... } under [mcp_servers]); a sub-table alone
//   ([mcp_servers.NAME.tools.x]) adds to a server defined elsewhere. A url key makes it http.
// - opens: the names whose table [mcp_servers.NAME] the text opens or creates — by its header (keys
//   or none), by a dotted key through it (mcp_servers.NAME.x... at the top, NAME.x... under
//   [mcp_servers]) or as a value (NAME = { ... }). wsg's block opens that table too, and TOML takes a
//   table once: a header twice, or a header for one dotted keys made, and Codex refuses the file.
// - envOpens: the same for [mcp_servers.NAME.env], which the block opens for a literal variable.
// - inline: the text sets mcp_servers itself as a value (mcp_servers = { ... }).
// - keyLines: the lines that are keys, for the line after the block.
// A header of a deeper sub-table ([mcp_servers.NAME.tools.x], [mcp_servers.NAME.env.X]) opens
// neither: TOML lets the table above it be defined once more. skip(i): lines left out (the block).
function scan(text, skip = () => false) {
  const names = new Map();
  const opens = new Set();
  const envOpens = new Set();
  let inline = false;
  let table = [];
  let depth = 0;
  let open = null;
  const lines = text.split('\n');
  const keyLines = new Set();
  const note = (segs, isUrl) => {
    const name = segs[1];
    const had = names.get(name) || { url: false };
    if (isUrl) had.url = true;
    names.set(name, had);
  };
  // The table at path, opened or created here.
  const opened = (p) => {
    if (p[0] !== 'mcp_servers') return;
    if (p.length === 2) opens.add(p[1]);
    if (p.length === 3 && p[2] === 'env') envOpens.add(p[1]);
  };
  lines.forEach((raw, i) => {
    if (skip(i)) return;
    const line = raw.replace(/\r$/, '');
    if (open || depth > 0) {
      ({ depth, open } = scanValue(line, depth, open));
      return;
    }
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const h = /^\[\[?(.*?)\]\]?\s*(#.*)?$/.exec(s);
    if (h) {
      const k = dottedKey(h[1]);
      table = k && !k.rest.trim() ? k.segs : [];
      opened(table);
      return;
    }
    const k = dottedKey(s);
    if (!k || !k.rest.startsWith('=')) return;
    keyLines.add(i);
    const full = [...table, ...k.segs];
    const value = k.rest.slice(1);
    if (full[0] === 'mcp_servers') {
      if (full.length === 1) inline = true;
      else {
        // The tables the key's dotted part creates, and the one it sets as a value.
        for (let n = table.length + 1; n <= full.length; n++) opened(full.slice(0, n));
        // url as the server's own key, or inside an inline table given for it. A key deeper than
        // the server's own table (env, tools) is a sub-table's; any key under [mcp_servers.NAME]
        // itself defines it.
        const isUrl = (full.length === 3 && full[2] === 'url') || (full.length === 2 && /(^|[{,\s])url\s*=/.test(value));
        if (full.length <= 3 || table.length === 2) note(full, isUrl);
      }
    }
    ({ depth, open } = scanValue(value, depth, open));
  });
  return { names, opens, envOpens, inline, keyLines };
}

// The global Codex servers ($CODEX_HOME/config.toml, else ~/.codex/config.toml): { home, found,
// servers: [{ name, transport }] } — names and transports only, never a command, an argument, a
// URL or a value. Servers a plugin provides are not in that file, so not here. A file that is
// missing or doesn't read gives none.
// trusted: the project paths the file trusts (trustedProjects), for wsg check.
function globalCodex(env = process.env) {
  const home = require('./skills').codexDir(env);
  let text;
  try {
    text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  } catch {
    return { home, found: false, servers: [], trusted: [] };
  }
  const { names } = scan(text);
  const servers = [...names.keys()].sort().map((name) => ({ name, transport: names.get(name).url ? 'http' : 'stdio' }));
  return { home, found: true, servers, trusted: trustedProjects(text) };
}

// Each line outside multi-line values with the table it sits in: [{ i, table, key, value }] for a
// key line (key: its dotted segments, value: the text after =), [{ i, table, header: true }] for a
// header. skip(i): lines left out.
function tomlLines(text, skip = () => false) {
  const out = [];
  let table = [];
  let depth = 0;
  let open = null;
  text.split('\n').forEach((raw, i) => {
    if (skip(i)) return;
    const line = raw.replace(/\r$/, '');
    if (open || depth > 0) {
      ({ depth, open } = scanValue(line, depth, open));
      return;
    }
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const h = /^\[\[?(.*?)\]\]?\s*(#.*)?$/.exec(s);
    if (h) {
      const k = dottedKey(h[1]);
      table = k && !k.rest.trim() ? k.segs : [];
      out.push({ i, table, header: true });
      return;
    }
    const k = dottedKey(s);
    if (!k || !k.rest.startsWith('=')) return;
    const value = k.rest.slice(1);
    out.push({ i, table, key: k.segs, value });
    ({ depth, open } = scanValue(value, depth, open));
  });
  return out;
}

// The project paths a Codex config trusts: [projects."<path>"] trust_level = "trusted", the dotted
// form too. Codex matches the real path of the folder it runs in. Inline tables are not read.
function trustedProjects(text) {
  const out = [];
  for (const l of tomlLines(text)) {
    if (l.header) continue;
    const full = [...l.table, ...l.key];
    if (full.length === 3 && full[0] === 'projects' && full[2] === 'trust_level' && /^\s*["']trusted["']\s*(#.*)?$/.test(l.value)) out.push(full[1]);
  }
  return out;
}

// What wsg's block on disk turns off: the names it gives enabled = false, [] without a block (or
// with broken markers).
function blockDisabled(text) {
  const lines = text.split('\n');
  let where;
  try {
    where = findBlock(lines, '');
  } catch {
    return [];
  }
  if (!where) return [];
  const out = [];
  for (const l of tomlLines(text, (i) => i <= where.begin || i >= where.end)) {
    const full = l.header ? null : [...l.table, ...l.key];
    if (full && full.length === 3 && full[0] === 'mcp_servers' && full[2] === 'enabled' && /^\s*false\s*(#.*)?$/.test(l.value)) out.push(full[1]);
  }
  return out;
}

// --- the block in the file

// Where the block is: { begin, end } line indexes, null for none; throws on half a block or two.
function findBlock(lines, file) {
  const at = (m) => lines.map((l, i) => (l.replace(/\r$/, '').trimEnd() === m ? i : -1)).filter((i) => i >= 0);
  const b = at(BEGIN);
  const e = at(END);
  if (!b.length && !e.length) return null;
  if (b.length !== 1 || e.length !== 1 || b[0] > e[0]) throw new Error(t('mcp.codexMarkers', { file, begin: BEGIN, end: END }));
  return { begin: b[0], end: e[0] };
}

// The workspace's .codex/config.toml as the render leaves it. text: the file as it is, null for
// none; wanted: codexWanted. Returns { body, remove, changed, taken, takenOff } — body null when the
// file stays as it is or goes; taken: the epic's servers left out because the owner's part of the
// file defines them already; takenOff: the same for the names turned off (the owner's own table for
// a global server: theirs to say) (each workspace's file is the owner's: a server or an enabled = false of
// theirs is never overwritten). Refuses (throws) half a block, mcp_servers set as a value, and keys
// right after the block (they would land in its last table). Nothing to render: a block there goes
// — and with it the blank line put before it; a file wsg made goes, an owner's keeps its bytes as
// they were, empty or not; a file without a block is left alone.
function renderCodexConfig(text, wanted, file) {
  const none = { body: null, remove: false, changed: false, taken: [], takenOff: [] };
  const want = wanted.servers.length || wanted.disabled.length;
  if (text === null) return want ? { body: `${blockLines(wanted).join('\n')}\n`, remove: false, changed: true, taken: [], takenOff: [] } : none;
  const lines = text.split('\n');
  let where;
  try {
    where = findBlock(lines, file);
  } catch (e) {
    // Nothing to render there: a stray marker of the owner's is not ours to fix.
    if (!want) return none;
    throw e;
  }
  if (!where && !want) return none;
  const crlf = text.includes('\r\n');
  const nl = crlf ? '\r\n' : '\n';
  let taken = [];
  let takenOff = [];
  let block = [];
  const inBlock = (i) => where && i >= where.begin && i <= where.end;
  const { opens, envOpens, inline, keyLines } = scan(text, inBlock);
  if (where) {
    // The first line after the block that says anything: a key there sits in the block's last table
    // now, and would sit in the owner's table above once the block goes — refused either way.
    for (let i = where.end + 1; i < lines.length; i++) {
      const s = lines[i].trim();
      if (!s || s.startsWith('#')) continue;
      if (keyLines.has(i)) throw new Error(t('mcp.codexKeysAfter', { file, end: END }));
      break;
    }
  }
  if (want) {
    // A table the owner's part opens already: the block can't open it again.
    const mine = (s) => opens.has(s.name) || (s.transport === 'stdio' && s.env.some((e) => !forwarded(e)) && envOpens.has(s.name));
    taken = wanted.servers.filter(mine).map((s) => s.name);
    takenOff = wanted.disabled.filter((n) => opens.has(n));
    const kept = { servers: wanted.servers.filter((s) => !mine(s)), disabled: wanted.disabled.filter((n) => !opens.has(n)) };
    block = blockLines(kept);
    if (block.length && inline) throw new Error(t('mcp.codexInline', { file }));
    if (!where && !block.length) return { ...none, taken, takenOff };
  }
  const out = block.map((l) => (crlf ? `${l}\r` : l));
  if (!where) {
    // Added at the end, after a blank line; a last line without its newline gets one, and the block
    // goes without its own: the file ends as it did, and taking the block out gives its bytes back.
    const ends = text === '' || text.endsWith('\n');
    const body = ends ? text : `${text}${nl}`;
    return { body: `${body}${nl}${block.join(nl)}${ends ? nl : ''}`, remove: false, changed: true, taken, takenOff };
  }
  const before = lines.slice(0, where.begin);
  const rest = lines.slice(where.end + 1);
  // A block that ends the file without a newline (added to a file that had none) stays so.
  if (!rest.length && out.length) out[out.length - 1] = out[out.length - 1].replace(/\r$/, '');
  let joined;
  if (out.length) joined = [...before, ...out, ...rest].join('\n');
  else {
    // The block is all there is, from the first line: the file is wsg's, and goes.
    if (!before.length && !rest.join('\n').trim()) return { body: null, remove: true, changed: true, taken, takenOff };
    // The blank line put before the block when it was added goes with it.
    if (before.length && before[before.length - 1].replace(/\r$/, '') === '') before.pop();
    // The newline put after the owner's last line goes too when the block ended the file.
    if (!rest.length && before.length) before[before.length - 1] = before[before.length - 1].replace(/\r$/, '');
    joined = [...before, ...rest].join('\n');
  }
  return { body: joined, remove: false, changed: joined !== text, taken, takenOff };
}

module.exports = {
  CODEX_CONFIG, BEGIN, END, dottedKey, trustedProjects, blockDisabled, tomlString, tomlKey, expands, codexBlocker, codexReady, needsGlobal, serverLines, codexWanted, blockLines, scan, globalCodex, findBlock, renderCodexConfig,
};
