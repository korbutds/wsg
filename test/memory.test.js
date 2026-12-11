'use strict';

// `wsg memory search` (lib/memory.js): tokens and stems, records, what is read and what is not,
// ranking, freshness, the command, and that it only reads. The epic and its tasks are made by wsg in a
// temporary WS_ROOT; the notes are written straight into them. Every command runs in a child process
// with its own HOME, WS_ROOT and config. Nothing here needs git, the network or a real agent.

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const M = require(path.join(ROOT, 'lib', 'memory.js'));
const W = require(path.join(ROOT, 'lib', 'workspace.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-memory-')));
const home = path.join(tmp, 'home');
const wsRoot = path.join(tmp, 'ws');
for (const d of [home, wsRoot]) fs.mkdirSync(d, { recursive: true });

const ENV = {
  PATH: process.env.PATH,
  HOME: home,
  WSG_LANG: 'en',
  WSG_CONFIG: path.join(tmp, 'no-config'),
  WS_ROOT: wsRoot,
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-config'),
  CODEX_HOME: path.join(tmp, 'codex-config'),
  WSG_NO_LAUNCH: '1',
  GIT_CONFIG_NOSYSTEM: '1',
};
const wsg = (args, { cwd = tmp, env = {} } = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env }, maxBuffer: 1 << 28 });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};
const json = (args, opts) => {
  const r = wsg([...args, '--json'], opts);
  let doc = null;
  try { doc = JSON.parse(r.out); } catch { /* the test says so */ }
  return { ...r, doc };
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const append = (file, text) => fs.appendFileSync(file, text);
// The results of a search, by --json.
const search = (words, opts = {}, extra = []) => {
  // --json before --: after it, every word is the query's.
  const r = wsg(['memory', 'search', ...extra, '--json', '--', ...words], opts);
  assert.strictEqual(r.code, 0, r.all);
  return JSON.parse(r.out).result;
};
const at = (results, file, line) => results.find((x) => x.path === file && (line === undefined || x.line === line));

let failed = 0;
let passed = 0;
const it = (name, fn) => {
  try { fn(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
};
let finished = false;
process.on('exit', () => {
  if (!finished) { console.log('\nFAIL  the suite stopped before the end'); process.exitCode = 1; }
});

console.log('tokens and stems');
{
  const table = {
    папк: ['папки', 'папка', 'папок', 'папках'],
    появи: ['появились', 'появился', 'появилась'],
    задач: ['задачи', 'задача', 'задачу'],
    решен: ['решение', 'решения', 'решений'],
    test: ['tests', 'testing', 'tested'],
    releas: ['release', 'released', 'releases'],
    build: ['builds', 'build'],
  };
  for (const [want, words] of Object.entries(table)) {
    it(`${words.join(', ')} -> ${want}`, () => assert.deepStrictEqual(words.map(M.stem), words.map(() => want)));
  }
  // Forms of one word share a stem, whatever it is.
  const same = [
    ['repository', 'repositories'], ['query', 'queries'], ['entry', 'entries'], ['dependency', 'dependencies'],
    ['use', 'uses', 'used', 'using'], ['alias', 'aliases'], ['embed', 'embedding', 'embedded'], ['apply', 'applies', 'applied'],
    ['файл', 'файла', 'файлы', 'файлов', 'файле'], ['раздел', 'раздела', 'разделы', 'разделе'], ['терминал', 'терминале'],
    ['поток', 'потока', 'потоки'],
  ];
  for (const words of same) {
    it(`${words.join(', ')}: one stem`, () => assert.deepStrictEqual(words.map(M.stem), words.map(() => M.stem(words[0]))));
  }
  it('different words keep different stems', () => {
    assert.notStrictEqual(M.stem('файл'), M.stem('фаза'));
    assert.notStrictEqual(M.stem('раздел'), M.stem('разделить'));
  });
  it('lower case, ё as е', () => assert.deepStrictEqual(M.tokenize('Ёлки ЕЛКИ'), [M.stem('елки'), M.stem('елки')]));
  it('stop words go, RU and EN', () => assert.deepStrictEqual(M.tokenize('Почему the shop и как'), ['shop']));
  it('stop words are function words only: content words stay', () => {
    assert.strictEqual(M.tokenize('можно нельзя после перед больше done один бывают').length, 8);
  });
  it('camelCase: the whole word and its parts', () => {
    const t = M.tokenize('addRestore');
    for (const w of [M.stem('addrestore'), 'add', M.stem('restore')]) assert.ok(t.includes(w), w);
  });
  it('identifiers: whole, unstemmed, and their parts', () => {
    const t = M.tokenize('see `coupon-sync-enabled`, txn.addRestore, lib/cart.js:42 and ~/.shop/config.toml.');
    for (const w of ['coupon-sync-enabled', 'txn.addrestore', 'lib/cart.js:42', '~/.shop/config.toml',
      'coupon', 'sync', M.stem('enabled'), 'txn', 'cart', '42', 'config', 'toml']) assert.ok(t.includes(w), w);
  });
  it('a flag of the query and of the text give the same token', () => {
    assert.ok(M.tokenize('--reset-to-base').includes('reset-to-base'));
    assert.ok(M.tokenize('use `wsg add --reset-to-base`').includes('reset-to-base'));
  });
}

console.log('\nrecords');
{
  const text = [
    '---', // 1
    'status: deprecated', // 2
    'superseded_by: knowledge.md', // 3
    '---', // 4
    '# Notes: ACME', // 5
    '', // 6
    '## Pitfalls', // 7
    '<!-- a template hint', // 8
    'over two lines -->', // 9
    '- first item, 2026-11-02', // 10
    '  continued', // 11
    '- second item', // 12
    '', // 13
    '```', // 14
    'code of the second item', // 15
    '# not a heading', // 16
    '```', // 17
    '', // 18
    'A paragraph.', // 19
    '', // 20
    'Another paragraph.', // 21
    '', // 22
    '### Later 2026-12-01', // 23
    '- FILL IN: nothing yet', // 24
    '- third item', // 25
    '', // 26
  ].join('\n');
  const r = M.chunk(text, { path: '/x/notes.md', class: 'note' });
  const texts = r.map((x) => x.text);
  it('a list item with its continuation is one record', () => assert.deepStrictEqual(r[0].text, '- first item, 2026-11-02\n  continued'));
  it('line numbers count the comment and the frontmatter', () => {
    assert.strictEqual(r[0].line, 10);
    assert.strictEqual(r[0].endLine, 11);
  });
  it('the heading path', () => assert.deepStrictEqual(r[0].heading, ['Notes: ACME', 'Pitfalls']));
  it('a code block joins the record before it; a # inside is no heading', () => {
    assert.match(r[1].text, /^- second item\n\n```\ncode of the second item\n# not a heading\n```$/);
    assert.strictEqual(r[1].endLine, 17);
  });
  it('paragraphs in a row join', () => assert.strictEqual(r[2].text, 'A paragraph.\n\nAnother paragraph.'));
  it('the comment is not read', () => assert.ok(!texts.some((x) => /template hint/.test(x))));
  it('the frontmatter is not a record', () => assert.ok(!texts.some((x) => /deprecated/.test(x))));
  it('FILL IN is no record', () => assert.ok(!texts.some((x) => /FILL IN/.test(x))));
  it('the date: from the text, else the nearest heading', () => {
    assert.strictEqual(r[0].date, '2026-11-02');
    assert.strictEqual(r.find((x) => x.text === '- third item').date, '2026-12-01');
    assert.strictEqual(r[1].date, null);
  });
  it('a long record is cut at lines', () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
    const parts = M.chunk(`# H\n\n${long}\n`, { path: '/x/a.md' });
    assert.ok(parts.length >= 2, String(parts.length));
    for (const p of parts) assert.ok(p.text.length <= 1500, String(p.text.length));
    assert.strictEqual(parts[0].line, 3);
    assert.strictEqual(parts[1].line, parts[0].endLine + 1);
  });
  it('CRLF reads as LF', () => assert.strictEqual(M.chunk('# H\r\n\r\n- a\r\n- b\r\n', { path: '/x' })[1].line, 4));
  it('a generated file keeps only what follows FILL IN as you go', () => {
    const rule = '---\n# generated by wsg: written by wsg add, removed by wsg remove\npaths:\n  - "api/**"\n---\n\n# Working in api\n\n- Target branch `main`.\n\nFILL IN as you go: facts.\n\n- ACME fact.\n';
    const kept = M.handWritten(rule);
    assert.strictEqual(kept.split('\n').length, rule.split('\n').length);
    assert.deepStrictEqual(M.chunk(kept, { path: '/x' }).map((x) => [x.text, x.line]), [['- ACME fact.', 13]]);
    assert.strictEqual(M.handWritten(rule.replace('\n- ACME fact.\n', '\n')), null);
  });
}

console.log('\ncomments, placeholders, front matter');
{
  const texts = (t) => M.chunk(t, { path: '/x' }).map((x) => [x.line, x.text]);
  it('an unclosed <!-- is text: the records after it stay', () => {
    assert.deepStrictEqual(texts('# N\n\n- wsg hide writes a `<!--` marker at column 0\n- second item survives?\n\n## Later\n\n- third item\n'), [
      [3, '- wsg hide writes a `<!--` marker at column 0'], [4, '- second item survives?'], [8, '- third item']]);
    assert.deepStrictEqual(texts('- a <!-- never closed\n- b\n'), [[1, '- a <!-- never closed'], [2, '- b']]);
  });
  it('a comment inside inline code or a fence stays, and is searchable', () => {
    const r = texts('- writes `<!-- hidden: KEY -->` at column 0\n\n```\n<!-- in a fence -->\n```\n');
    assert.strictEqual(r[0][1], '- writes `<!-- hidden: KEY -->` at column 0\n\n```\n<!-- in a fence -->\n```');
    assert.ok(M.tokenize(r[0][1]).includes('hidden'));
  });
  it('a real comment goes, in a line or over lines, the line numbers stay', () => {
    assert.deepStrictEqual(texts('- a <!-- hint --> b\n<!-- over\ntwo -->\n\n- c\n'), [[1, '- a  b'], [5, '- c']]);
  });
  it('a placeholder goes, the text next to it stays', () => {
    assert.deepStrictEqual(texts('## Why section\n\nFILL IN: describe the reason.\n\nA real hand-written paragraph about ACME walrus coupons.'),
      [[5, 'A real hand-written paragraph about ACME walrus coupons.']]);
    assert.deepStrictEqual(texts('- FILL IN: the items\n  the ACME walrus continuation\n'), [[2, 'the ACME walrus continuation']]);
    assert.deepStrictEqual(texts('First paragraph.\n\nFILL IN: x\n\nSecond paragraph.\n'), [[1, 'First paragraph.'], [5, 'Second paragraph.']]);
  });
  it('a BOM is not text', () => assert.deepStrictEqual(texts('\uFEFF# H\n\n- a\n'), [[3, '- a']]));
  it('--- without key: value lines is text, not front matter', () => {
    assert.deepStrictEqual(texts('---\nnot yaml here\n---\ntext\n'), [[1, '---\nnot yaml here\n---\ntext']]);
    assert.deepStrictEqual(M.prepare('---\nstatus: deprecated\ntags:\n  - a\n---\nx\n').meta, { status: 'deprecated', supersededBy: null });
  });
  it('a fence indented inside a list item is a fence', () => {
    assert.deepStrictEqual(texts('- item\n\n    ```\n    # not a heading\n    ```\n- next\n'),
      [[1, '- item\n\n    ```\n    # not a heading\n    ```'], [6, '- next']]);
  });
}

console.log('\nlinear time on hostile text');
{
  const fast = (name, fn) => it(`${name}: under 1 s`, () => {
    const t = Date.now();
    fn();
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  });
  fast('a heading with 2000 spaces', () => M.chunk(`# title${' '.repeat(2000)}x`, { path: '/x' }));
  fast('a heading of 200000 spaces and #', () => M.chunk(`#${' '.repeat(100000)}x #${' '.repeat(100000)}`, { path: '/x' }));
  fast('evidence of a. x 80000', () => M.evidenceOf('a.'.repeat(80000)));
  fast('evidence of ab- x 20000', () => M.evidenceOf('ab-'.repeat(20000)));
  fast('evidence of 50000 #N', () => M.evidenceOf('a #1 '.repeat(50000)));
  fast('front matter with 100000 spaces', () => M.prepare(`---\nstatus:${' '.repeat(100000)}x\n---\n`));
  fast('100000 unclosed comments', () => M.prepare('<!-- '.repeat(100000)));
  fast('backtick runs with a comment', () => M.prepare(`<!-- -->${'` `` '.repeat(50000)}`));
  fast('tokens of separators', () => M.tokenize(`a${'-'.repeat(100000)}b`));
  fast('a placeholder-like line of spaces', () => M.chunk(`${' '.repeat(100000)}x`, { path: '/x' }));
  {
    const rec = (text) => ({ path: '/a/1.md', line: 1, endLine: 1, heading: ['N'], text, lines: [{ n: 1, text }], class: 'note', task: null, date: null });
    fast('replaced by and an unclosed backtick of 80000 /', () => M.rank([rec(`walrus replaced by \`${'/'.repeat(80000)}`)], 'walrus'));
    fast('replaced by and an unclosed backtick of a/ x 40000', () => M.rank([rec(`walrus replaced by \`${'a/'.repeat(40000)}`)], 'walrus'));
    fast('replaced by [ x 20000', () => M.rank([rec(`walrus ${'replaced by ['.repeat(20000)}`)], 'walrus'));
  }
}

console.log('\nevidence');
{
  it('a common word before #N is not kept', () => {
    assert.deepStrictEqual(M.evidenceOf('fixed since #14, see #5'), ['#14', '#5']);
  });
  it('PR, MR, issue, a source, a name-like word are kept', () => {
    assert.deepStrictEqual(M.evidenceOf('PR #7, MR #8, issue #9, Shop #10, api-v2 #11, api #12, coupons #13', new Set(['api'])),
      ['PR #7', 'MR #8', 'issue #9', 'Shop #10', 'api-v2 #11', 'api #12', '#13']);
  });
  it('no reference after step, color, item, no.; no hex colour', () => {
    assert.deepStrictEqual(M.evidenceOf('step #2, color #123, item #4, no. #5, #123456, #12ab'), []);
  });
  it('hashes and file:line first, so the cap does not cut them', () => {
    const e = M.evidenceOf(`${Array.from({ length: 10 }, (_, i) => `#${i + 1}`).join(' ')} \`a1b2c3d\` src/cart.js:42`);
    assert.strictEqual(e.length, 8);
    assert.deepStrictEqual(e.slice(0, 2), ['a1b2c3d', 'src/cart.js:42']);
  });
}

console.log('\nranking on records');
{
  const rec = (file, text, { cls = 'note', date = null, heading = ['Notes'], line = 1 } = {}) => ({
    path: file, line, endLine: line, heading, text, lines: [{ n: line, text }], class: cls, task: null, date,
  });
  it('a short line does not swallow a long record of other words', () => {
    const r = M.rank([
      rec('/a/knowledge.md', '- walrus coupons sync drops codes', { cls: 'knowledge' }),
      rec('/a/x/notes.md', 'walrus coupons sync drops codes while the ACME basket waits for the courier, the cashier, the label printer and the warehouse scale'),
    ], 'walrus coupons').results;
    assert.strictEqual(r.length, 2);
    assert.deepStrictEqual(r[0].also, []);
  });
  it('a shared heading does not make records twins', () => {
    const h = ['Notes', 'ACME walrus coupons basket courier label'];
    const r = M.rank([rec('/a/1.md', 'walrus one', { heading: h }), rec('/a/2.md', 'walrus two', { heading: h })], 'walrus').results;
    assert.strictEqual(r.length, 2);
  });
  it('also holds 2 at most; the rest is left out', () => {
    const t = '- walrus coupons drop when the ACME basket sync runs';
    const r = M.rank([rec('/a/knowledge.md', t, { cls: 'knowledge' }), rec('/a/1/notes.md', t), rec('/a/2/notes.md', t), rec('/a/3/notes.md', t)],
      'walrus coupons').results;
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].also.length, 2);
  });
  it('equal scores: the newer date first, then the path', () => {
    const r = M.rank([
      rec('/a/b.md', 'walrus', { date: '2026-01-01' }), rec('/a/c.md', 'walrus', { date: '2026-02-01' }),
      rec('/a/a.md', 'walrus', { date: '2026-01-01' }), rec('/a/0.md', 'walrus'),
    ], 'walrus').results;
    assert.deepStrictEqual(r.map((x) => x.path), ['/a/c.md', '/a/a.md', '/a/b.md', '/a/0.md']);
  });
  it('a question of stop words only is searched with them', () => {
    const r = M.rank([rec('/a/1.md', 'To be or not to be'), rec('/a/2.md', 'walrus')], 'to be').results;
    assert.deepStrictEqual(r.map((x) => x.path), ['/a/1.md']);
  });
  it('superseded: only an explicit replacement', () => {
    const marked = (text) => M.rank([rec('/a/1.md', `walrus ${text}`)], 'walrus').results[0].superseded;
    for (const t of ['notifications are replaced by id', 'ничего не заменено', 'status: outdated', 'the pitfall above is outdated',
      'obsolete builds are removed', 'устарело', 'вариант отброшен (заменено этим решением)',
      'replaced by `id`', 'replaced by [1]', 'not superseded by anything', 'never superseded by anything',
      'isn’t superseded by anything', "isn't superseded by anything"]) assert.strictEqual(marked(t), false, t);
    for (const t of ['superseded by the cause above', 'replaced by `knowledge.md`', 'replaced by [the rule](rules.md)']) {
      assert.strictEqual(marked(t), true, t);
    }
  });
  it('a record and its negation are no twins', () => {
    const r = M.rank([rec('/a/1.md', '- ACME coupons are enabled for shop baskets at checkout'),
      rec('/a/2.md', '- ACME coupons are not enabled for shop baskets at checkout')], 'coupons').results;
    assert.strictEqual(r.length, 2);
    const ru = M.rank([rec('/a/1.md', '- Купоны ACME включены для корзин магазина на кассе'),
      rec('/a/2.md', '- Купоны ACME не включены для корзин магазина на кассе')], 'купоны').results;
    assert.strictEqual(ru.length, 2);
    const curly = M.rank([rec('/a/1.md', '- ACME coupons are enabled for shop baskets at checkout'),
      rec('/a/2.md', '- ACME coupons aren’t enabled for shop baskets at checkout')], 'coupons').results;
    assert.strictEqual(curly.length, 2);
  });
  it('a number sign or a flag is no negation: the repeat still folds', () => {
    const r = M.rank([rec('/a/1.md', '- ACME coupons are enabled for shop baskets at checkout'),
      rec('/a/2.md', '- ACME coupons are enabled for shop baskets at checkout (no. 5, --no-verify)')], 'coupons').results;
    assert.strictEqual(r.length, 1);
  });
  it('the excerpt keeps the line with the hit: the best line first, a long line cut around it', () => {
    const lines = (text) => ({ ...rec('/a/1.md', text), lines: text.split('\n').map((t, i) => ({ n: i + 1, text: t })) });
    const long = `ACME ${'basket courier label '.repeat(20)}walrus coupons end.`;
    const a = M.rank([lines(long)], 'walrus').results[0].excerpt;
    assert.match(a, /walrus/);
    assert.ok(a.length <= 280, a.length);
    const b = M.rank([lines([`${'basket '.repeat(40)}`, `${'courier '.repeat(40)}`, 'the walrus line'].join('\n'))], 'walrus').results[0].excerpt;
    assert.match(b, /the walrus line/);
    assert.ok(b.length <= 280, b.length);
    for (const [q, word] of [['item', 'addItem'], ['restore', 'txnAddRestore']]) {
      const c = M.rank([lines(`ACME ${'basket courier label '.repeat(20)}then cart.${word} fails.`)], q).results[0].excerpt;
      assert.match(c, new RegExp(word), q);
      assert.ok(c.length <= 280, c.length);
    }
  });
  it('replaces nothing, заменяется: no mark', () => {
    const r = M.rank([rec('/a/1.md', 'The walrus cache replaces nothing.'), rec('/a/2.md', 'Кэш walrus заменяется позже.')], 'walrus').results;
    for (const x of r) assert.strictEqual(x.supersedes, false, x.path);
  });
}

(async () => {
  assert.strictEqual(wsg(['new', 'shop', '--kind', 'epic', '--no-launch']).code, 0);
  for (const task of ['pay', 'cart', 'docs']) {
    const r = wsg(['new', task, '--epic', 'shop', '--no-code', '--no-launch']);
    assert.strictEqual(r.code, 0, r.all);
  }
  assert.strictEqual(wsg(['new', 'solo', '--no-code', '--no-launch']).code, 0);
  assert.strictEqual(wsg(['new', 'ship', '--epic', 'shop', '--no-code', '--no-launch']).code, 0);
  const shop = path.join(wsRoot, 'shop');
  const pay = path.join(shop, 'pay');
  const cart = path.join(shop, 'cart');
  const docs = path.join(shop, 'docs');
  const solo = path.join(wsRoot, 'solo');
  const knowledge = path.join(shop, 'knowledge.md');
  const payNotes = path.join(pay, 'notes.md');
  const cartNotes = path.join(cart, 'notes.md');
  const lineOf = (file, needle) => fs.readFileSync(file, 'utf8').split('\n').findIndex((l) => l.includes(needle)) + 1;

  // The case of a cause found late: the epic's knowledge holds it, the task's notes hold the cause
  // that replaced an earlier hypothesis, another task merged the same line into the epic.
  append(knowledge, '- The ACME shop checkout drops coupons while `coupon-sync-enabled` is on in `config/shop.toml`; turning it off fixes it. Evidence: PR #12, since #13, `a1b2c3d`, `src/cart.js:42`. 2026-12-02.\n');
  append(payNotes, [
    '',
    '### 2026-12-02 cause',
    '',
    'Cause (2026-12-02, read-only checks, supersedes the hypothesis further down): coupon sync rewrites the basket before the payment step.',
    '',
    '### 2026-11-30 hypothesis',
    '',
    '- Hypothesis: the payment gateway trusts only listed coupon codes, so the checkout drops coupons. Superseded by the cause above.',
    '',
  ].join('\n'));
  append(cartNotes, [
    '',
    '### Merged into the epic 2026-12-03',
    '',
    'To `knowledge.md` (Pitfalls).',
    '',
    '- The ACME shop checkout drops coupons while `coupon-sync-enabled` is on in `config/shop.toml`; turning it off fixes it. 2026-12-02.',
    '- Refunds retry twice on gateway timeouts, then stop. 2026-12-03.',
    '',
  ].join('\n'));
  append(path.join(docs, 'notes.md'), '\n- 2026-12-04: `wsg add --reset-to-base` moves the shop branch to its base.\n');
  append(path.join(solo, 'notes.md'), '\n- 2026-12-04: the solo invoice export uses ACME paper sizes.\n');
  assert.strictEqual(wsg(['status', 'shop/pay', 'review']).code, 0);
  // A notes.md without an H1.
  fs.writeFileSync(path.join(shop, 'ship', 'notes.md'), '## For the epic\n\n- Shipping labels print twice on the ACME printer. 2026-12-07.\n');
  // Two merges into two files in one section.
  append(cartNotes, [
    '',
    '### Merged into the epic 2026-12-06',
    '',
    'To `knowledge.md` (Pitfalls).',
    '',
    '- Parcel lockers close at nine. 2026-12-06.',
    '',
    'To `decisions.md` (Delivery).',
    '',
    '- Couriers pick up twice a day. 2026-12-06.',
    '',
  ].join('\n'));
  // A merge into the epic's rule: the task has its own generated copy of that rule.
  append(payNotes, [
    '',
    '### Merged into the epic 2026-12-07',
    '',
    'Gateway keys -> `.claude/rules/api.md`.',
    '',
    '- Gateway retries need idempotency keys. 2026-12-07.',
    '',
  ].join('\n'));
  // A record that names what it supersedes, and one that names what replaced it.
  append(knowledge, '- Basket totals round half up (supersedes `pay/notes.md`). 2026-12-06.\n');
  append(payNotes, '\n- Basket totals round down. Superseded by `knowledge.md`.\n');
  // Each class.
  append(path.join(shop, 'decisions.md'), '\n## Pallets\n\nPallets ship on Mondays only.\n');
  append(path.join(shop, 'tasks.md'), '\n- `pay/` - 2026-12-06, pallet labels fixed.\n');
  append(path.join(pay, 'plan.md'), '\n- Pallet scale calibration.\n');
  // Russian, end to end.
  append(payNotes, '\n- 2026-12-06: Файлы раздела склада появились в терминале после загрузки.\n');

  console.log('\nwhat is read');
  {
    // Rules: the epic's own facts after FILL IN as you go; a task's copy without any is skipped.
    const ruleHead = '---\n# generated by wsg: written by wsg add, removed by wsg remove\npaths:\n  - "api/**"\n---\n\n# Working in api\n\n- Verification: `npm test` rulerendered\n\n';
    write(path.join(shop, '.claude', 'rules', 'api.md'), `${ruleHead}FILL IN as you go: facts.\n\n- The api runs tests in 7 minutes rulefact.\n`);
    write(path.join(pay, '.claude', 'rules', 'api.md'), `${ruleHead}FILL IN as you go: facts.\n`);
    append(path.join(shop, 'README.md'), '\nrenderedword\n');
    append(path.join(pay, 'AGENTS.md'), '\n## Why\n\nACME wants whyword.\n\n## Layout\n\nlayoutword here.\n');
    // Not notes: a link, a checkout, node_modules, a source's directory.
    const outside = path.join(tmp, 'outside');
    write(path.join(outside, 'notes.md'), 'linkword\n');
    fs.symlinkSync(outside, path.join(shop, 'linked'));
    fs.symlinkSync(path.join(outside, 'notes.md'), path.join(shop, 'linked.md'));
    write(path.join(shop, 'checkout', '.git'), 'gitdir: /nowhere\n');
    write(path.join(shop, 'checkout', 'doc.md'), 'gitword\n');
    write(path.join(pay, 'node_modules', 'x', 'readme.md'), 'nodeword\n');
    write(path.join(shop, 'api', 'doc.md'), 'sourceword\n');
    write(path.join(shop, '.hidden', 'doc.md'), 'hiddenword\n');
    // Read: history/ and the like, three levels down, not four.
    write(path.join(shop, 'history', '2026', '11', 'old.md'), '- historyword of 2026-11-01\n');
    write(path.join(shop, 'history', '2026', '11', '30', 'deep.md'), 'deepword\n');
    write(path.join(pay, '.learnings', 'lesson.md'), '- learnword: ACME lesson\n');
    // Too large: skipped, said so.
    write(path.join(shop, 'history', 'big.md'), `bigword\n${'x'.repeat(600 * 1024)}\n`);

    const state = W.readState(shop);
    const all = M.collect(shop, { ...state, sources: [...state.sources, { name: 'api' }] });
    const words = all.chunks.map((x) => x.text).join('\n');
    const has = (w) => words.includes(w);
    it('the epic rule: its facts, not the rendered part', () => {
      assert.ok(has('rulefact'));
      assert.ok(!has('rulerendered'));
      assert.strictEqual(all.chunks.find((x) => x.text.includes('rulefact')).class, 'rule');
    });
    it('a task rule with nothing after FILL IN as you go is skipped', () => {
      assert.ok(!all.chunks.some((x) => x.path === path.join(pay, '.claude', 'rules', 'api.md')));
    });
    it('epic-knowledge.md is skipped', () => assert.ok(!all.chunks.some((x) => x.path.endsWith('epic-knowledge.md'))));
    it('CLAUDE.md, README.md, SETUP.md are skipped', () => {
      assert.ok(!has('renderedword'));
      assert.ok(!all.chunks.some((x) => /(CLAUDE|README|SETUP)\.md$/.test(x.path)));
    });
    it('AGENTS.md: only the owner\'s sections', () => {
      assert.ok(has('whyword'));
      assert.ok(!has('layoutword'));
      assert.strictEqual(all.chunks.find((x) => x.text.includes('whyword')).class, 'rule');
    });
    it('links are not followed', () => assert.ok(!has('linkword')));
    it('a directory with .git is skipped', () => assert.ok(!has('gitword')));
    it('node_modules is skipped', () => assert.ok(!has('nodeword')));
    it('a source\'s directory is skipped', () => assert.ok(!has('sourceword')));
    it('hidden directories are skipped, .learnings is read', () => {
      assert.ok(!has('hiddenword'));
      assert.ok(has('learnword'));
    });
    it('three levels down are read, four are not', () => {
      assert.ok(has('historyword'));
      assert.ok(!has('deepword'));
    });
    it('a file over 512 KB is skipped with its reason', () => {
      assert.ok(!has('bigword'));
      assert.deepStrictEqual(all.skipped, [{ path: path.join(shop, 'history', 'big.md'), reason: 'too_large' }]);
    });
    it('tasks are read, with their status; template placeholders are not', () => {
      const p = all.chunks.find((x) => x.text.includes('payment gateway'));
      assert.deepStrictEqual(p.task, { slug: 'pay', status: 'review', archived: false });
      assert.ok(!has('FILL IN'));
    });
    it('AGENTS.md: the sentences wsg writes into the owner\'s sections are left out', () => {
      const T = require(path.join(ROOT, 'lib', 'templates.js'));
      const agents = all.chunks.filter((x) => x.path === path.join(pay, 'AGENTS.md')).map((x) => x.text).join('\n');
      assert.ok(fs.readFileSync(path.join(pay, 'AGENTS.md'), 'utf8').includes(T.AGENTS_FIXED.outOfScope));
      for (const l of T.AGENTS_FIXED_LINES) assert.ok(!agents.includes(l), l);
      assert.ok(agents.includes('whyword'));
    });
    it('## For the epic in a notes.md without an H1 is a finding', () => {
      assert.strictEqual(all.chunks.find((x) => x.text.includes('Shipping labels')).class, 'finding');
    });
    it('classes: decision, outcome, doc', () => {
      assert.strictEqual(all.chunks.find((x) => x.text.includes('Pallets ship')).class, 'decision');
      assert.strictEqual(all.chunks.find((x) => x.text.includes('pallet labels fixed')).class, 'outcome');
      assert.strictEqual(all.chunks.find((x) => x.text.includes('Pallet scale')).class, 'doc');
    });
    it('a rules directory that does not read is skipped, the walk goes on', () => {
      const rules = path.join(shop, 'ship', '.claude', 'rules');
      fs.chmodSync(rules, 0o000);
      try {
        const again = M.collect(shop, state);
        assert.ok(again.chunks.some((x) => x.text.includes('Shipping labels')));
      } finally {
        fs.chmodSync(rules, 0o755);
      }
    });
    it('classes: knowledge, finding, merged, note', () => {
      assert.strictEqual(all.chunks.find((x) => x.path === knowledge && x.text.includes('coupon')).class, 'knowledge');
      assert.strictEqual(all.chunks.find((x) => x.path === cartNotes && x.text.includes('Refunds')).class, 'merged');
      assert.strictEqual(all.chunks.find((x) => x.path === payNotes && x.text.includes('Hypothesis')).class, 'note');
    });
    const big = json(['memory', 'search', 'coupons'], { cwd: shop });
    it('the command reports the large file', () => {
      assert.deepStrictEqual(big.doc.result.scanned.skipped, [{ path: path.join(shop, 'history', 'big.md'), reason: 'too_large' }]);
      assert.ok(big.doc.warnings.some((w) => w.includes('big.md')), JSON.stringify(big.doc.warnings));
    });
    fs.rmSync(path.join(shop, 'history', 'big.md'));
  }

  console.log('\nranking');
  {
    const r = search(['why', 'does', 'the', 'checkout', 'drop', 'coupons'], { cwd: pay }, ['--limit', '10']);
    const k = r.results[0];
    it('the epic\'s knowledge comes first', () => {
      assert.strictEqual(k.path, knowledge, JSON.stringify(r.results.map((x) => [x.path, x.line])));
      assert.strictEqual(k.class, 'knowledge');
      assert.strictEqual(k.task, null);
    });
    it('the same line merged from a task goes into also', () => {
      assert.deepStrictEqual(k.also, [{ path: cartNotes, line: lineOf(cartNotes, 'turning it off') }]);
      assert.ok(!at(r.results, cartNotes, lineOf(cartNotes, 'turning it off')));
    });
    it('evidence: from the record only', () => assert.deepStrictEqual(k.evidence, ['a1b2c3d', 'src/cart.js:42', 'PR #12', '#13']));
    const hyp = at(r.results, payNotes, lineOf(payNotes, 'Hypothesis'));
    it('the hypothesis is still found, marked superseded, below the knowledge', () => {
      assert.ok(hyp, JSON.stringify(r.results.map((x) => [x.path, x.line])));
      assert.strictEqual(hyp.superseded, true);
      assert.strictEqual(hyp.supersedes, false);
      assert.ok(hyp.rank > k.rank);
    });
    it('a task\'s status is where the record is, never evidence', () => {
      assert.deepStrictEqual(hyp.task, { slug: 'pay', status: 'review', archived: false });
      assert.deepStrictEqual(hyp.evidence, []);
    });
    const cause = search(['coupon', 'sync', 'rewrites', 'basket'], { cwd: pay }).results;
    const c = at(cause, payNotes, lineOf(payNotes, 'Cause ('));
    it('a record that supersedes another is marked so, its old record in the same file', () => {
      assert.ok(c, JSON.stringify(cause.map((x) => [x.path, x.line])));
      assert.deepStrictEqual(c.supersedes, { path: payNotes });
      assert.strictEqual(c.superseded, false);
      assert.strictEqual(c.date, '2026-12-02');
    });
    const merged = search(['refunds', 'retry', 'timeouts'], { cwd: shop }).results;
    it('a merged record names where the epic took it', () => {
      assert.strictEqual(merged[0].path, cartNotes);
      assert.strictEqual(merged[0].class, 'merged');
      assert.deepStrictEqual(merged[0].mergedTo, [knowledge]);
      assert.deepStrictEqual(merged[0].task, { slug: 'cart', status: 'open', archived: false });
    });
    it('each merged record: the nearest To line above it', () => {
      assert.deepStrictEqual(search(['parcel', 'lockers'], { cwd: shop }).results[0].mergedTo, [knowledge]);
      assert.deepStrictEqual(search(['couriers', 'pick'], { cwd: shop }).results[0].mergedTo, [path.join(shop, 'decisions.md')]);
    });
    it('a merge into a rule names the epic\'s rule, not the task\'s copy; "->" lines count', () => {
      const r = search(['gateway', 'idempotency', 'keys'], { cwd: shop }).results;
      assert.strictEqual(r[0].path, payNotes);
      assert.deepStrictEqual(r[0].mergedTo, [path.join(shop, '.claude', 'rules', 'api.md')]);
    });
    it('supersedes a file it names; replacedBy from the text', () => {
      const r = search(['basket', 'totals', 'round'], { cwd: shop }).results;
      const up = r.find((x) => x.path === knowledge);
      const down = r.find((x) => x.path === payNotes);
      assert.deepStrictEqual(up.supersedes, { path: payNotes });
      assert.strictEqual(down.superseded, true);
      assert.strictEqual(down.replacedBy, knowledge);
      assert.ok(up.rank < down.rank);
    });
    it('a Russian question finds Russian notes', () => {
      const r = search(['Почему', 'файл', 'появился', 'в', 'разделе?'], { cwd: shop }).results;
      assert.strictEqual(r[0].path, payNotes);
      assert.match(r[0].excerpt, /Файлы раздела склада/);
    });
    write(path.join(shop, 'history', 'okf.md'), '---\nstatus: deprecated\nsuperseded_by: knowledge.md\n---\n\n- okfword ACME entry\n');
  }

  console.log('\nthe command');
  {
    const fromTask = json(['memory', 'search', 'coupons'], { cwd: pay });
    it('from a task: searches its epic, the envelope', () => {
      assert.strictEqual(fromTask.code, 0, fromTask.all);
      assert.strictEqual(fromTask.doc.ok, true);
      assert.strictEqual(fromTask.doc.command, 'memory search');
      const r = fromTask.doc.result;
      assert.deepStrictEqual(Object.keys(r), ['query', 'workspace', 'epic', 'scanned', 'tookMs', 'results']);
      assert.deepStrictEqual(r.epic, { slug: 'shop', path: shop });
      assert.strictEqual(r.query, 'coupons');
      assert.ok(r.scanned.files > 0 && r.scanned.chunks > 0);
      assert.ok(Number.isInteger(r.tookMs));
      assert.deepStrictEqual(Object.keys(r.results[0]), ['rank', 'path', 'line', 'endLine', 'heading', 'class', 'task', 'date',
        'score', 'excerpt', 'evidence', 'supersedes', 'superseded', 'replacedBy', 'mergedTo', 'also']);
      assert.ok(r.results.length <= 5);
    });
    it('from the epic, and with --ws, the same', () => {
      const a = json(['memory', 'search', 'coupons'], { cwd: shop }).doc.result.results.map((x) => [x.path, x.line]);
      const b = json(['memory', 'search', 'coupons', '--ws', 'shop']).doc.result.results.map((x) => [x.path, x.line]);
      const c = json(['memory', 'search', 'coupons', '--ws', 'shop/pay']).doc.result.results.map((x) => [x.path, x.line]);
      const d = fromTask.doc.result.results.map((x) => [x.path, x.line]);
      assert.deepStrictEqual(a, d);
      assert.deepStrictEqual(b, d);
      assert.deepStrictEqual(c, d);
    });
    it('OKF frontmatter: deprecated, with superseded_by', () => {
      const x = search(['okfword'], { cwd: shop }).results[0];
      assert.strictEqual(x.superseded, true);
      assert.strictEqual(x.replacedBy, knowledge);
    });
    it('a task outside an epic: its own folder', () => {
      const r = json(['memory', 'search', 'invoice'], { cwd: solo });
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.epic, null);
      assert.strictEqual(r.doc.result.workspace, solo);
      assert.strictEqual(r.doc.result.results[0].path, path.join(solo, 'notes.md'));
      assert.strictEqual(json(['memory', 'search', 'coupons'], { cwd: solo }).doc.result.results.length, 0);
    });
    it('not in a workspace: exit 2', () => {
      const r = wsg(['memory', 'search', 'coupons'], { cwd: tmp });
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.err, /not inside a wsg workspace/);
    });
    it('no query: exit 2', () => {
      assert.strictEqual(wsg(['memory', 'search'], { cwd: shop }).code, 2);
      assert.strictEqual(wsg(['memory', 'search', '  '], { cwd: shop }).code, 2);
      assert.strictEqual(json(['memory', 'search'], { cwd: shop }).doc.error.code, 'invalid_input');
    });
    it('a bad --limit: exit 2', () => {
      for (const v of ['0', '51', 'x', '2.5', '-1']) assert.strictEqual(wsg(['memory', 'search', 'coupons', `--limit=${v}`], { cwd: shop }).code, 2, v);
      assert.strictEqual(json(['memory', 'search', 'coupons', '--limit', '1'], { cwd: shop }).doc.result.results.length, 1);
    });
    it('wsg memory alone, or an unknown word: exit 2', () => {
      assert.strictEqual(wsg(['memory'], { cwd: shop }).code, 2);
      assert.strictEqual(wsg(['memory', 'find', 'x'], { cwd: shop }).code, 2);
    });
    it('a word that starts with -: refused as a flag, found after --', () => {
      assert.strictEqual(wsg(['memory', 'search', '--reset-to-base'], { cwd: shop }).code, 2);
      const r = search(['--reset-to-base'], { cwd: shop }).results;
      assert.strictEqual(r[0].path, path.join(docs, 'notes.md'));
    });
    it('nothing found: exit 0, said so', () => {
      const r = wsg(['memory', 'search', 'zzzunknownword'], { cwd: shop });
      assert.strictEqual(r.code, 0, r.all);
      assert.match(r.out, /^Nothing found \(epic shop, \d+ records read\)\n$/);
      assert.deepStrictEqual(json(['memory', 'search', 'zzzunknownword'], { cwd: shop }).doc.result.results, []);
    });
    it('plain output: paths relative to the current folder', () => {
      const r = wsg(['memory', 'search', 'checkout', 'coupons'], { cwd: pay });
      assert.strictEqual(r.code, 0, r.all);
      assert.match(r.out, /^Found \d+ of \d+ records in \d+ ms \(epic shop\)\n/);
      assert.match(r.out, /^1\. \.\.\/knowledge\.md:\d+ - Pitfalls\n/m);
      assert.match(r.out, /^ {3}also: \.\.\/cart\/notes\.md:\d+$/m);
      assert.match(r.out, /^ {3}evidence: a1b2c3d, src\/cart\.js:42, PR #12, #13$/m);
      assert.match(r.out, /notes\.md:\d+ - 2026-11-30 hypothesis \[task review, superseded\]/);
      assert.ok(!r.out.includes(tmp), 'absolute path in the plain output');
    });
    it('Russian labels with WSG_LANG=ru', () => {
      const r = wsg(['memory', 'search', 'checkout', 'coupons'], { cwd: pay, env: { WSG_LANG: 'ru' } });
      assert.match(r.out, /^Найдено \d+ из \d+ записей за \d+ мс \(эпик shop\)\n/);
      assert.match(r.out, /также: \.\.\/cart\/notes\.md/);
    });
    it('help: wsg help memory and wsg memory search --help', () => {
      const h = wsg(['help', 'memory']);
      assert.strictEqual(h.code, 0);
      assert.match(h.out, /^wsg memory search\b/m);
      assert.match(h.out, /-- --reset-to-base/);
      assert.strictEqual(wsg(['memory', 'search', '--help']).out, h.out);
    });
  }

  console.log('\nonly reads');
  {
    const snapshot = (dir) => {
      const out = {};
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          const st = fs.lstatSync(p);
          if (e.isDirectory()) {
            out[p] = ['dir', st.mtimeMs];
            walk(p);
          }
          else out[p] = [st.size, st.mtimeMs, e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : fs.readlinkSync(p)];
        }
      };
      walk(dir);
      return out;
    };
    const before = snapshot(shop);
    wsg(['memory', 'search', 'coupons'], { cwd: pay });
    json(['memory', 'search', 'coupons', '--limit', '50'], { cwd: shop });
    it('size, mtime and hash of every file of the epic are the same after a search', () => assert.deepStrictEqual(snapshot(shop), before));
    it('no lock left', () => assert.ok(!fs.existsSync(path.join(shop, '.claude', 'wsg.lock'))));
  }

  console.log('\nfreshness');
  {
    const k = fs.readFileSync(knowledge, 'utf8');
    fs.writeFileSync(knowledge, k.replace('turning it off fixes it', 'a voucher refresh fixes it'));
    it('an edit: the new wording is found, the old is not', () => {
      assert.ok(search(['voucher', 'refresh'], { cwd: shop }).results.some((x) => x.path === knowledge));
      assert.ok(!search(['turning', 'off', 'fixes'], { cwd: shop }).results.some((x) => x.path === knowledge));
    });
    // A record moved from a task's notes into knowledge.md.
    const moved = '- Gift cards are charged before coupons in the ACME shop. 2026-12-05.';
    append(path.join(docs, 'notes.md'), `\n## For the epic\n\n${moved}\n`);
    const before = search(['gift', 'cards', 'charged'], { cwd: shop }).results;
    it('a finding of a task before it moves', () => {
      assert.strictEqual(before[0].path, path.join(docs, 'notes.md'));
      assert.strictEqual(before[0].class, 'finding');
    });
    fs.writeFileSync(path.join(docs, 'notes.md'), fs.readFileSync(path.join(docs, 'notes.md'), 'utf8').replace(moved, ''));
    append(knowledge, `${moved}\n`);
    it('a move: found at its new place', () => {
      const r = search(['gift', 'cards', 'charged'], { cwd: shop }).results;
      assert.strictEqual(r[0].path, knowledge);
      assert.ok(!r.some((x) => x.path === path.join(docs, 'notes.md')));
    });
    fs.rmSync(path.join(solo, 'notes.md'));
    it('a deletion: the file is gone from the results', () => {
      assert.ok(!search(['invoice'], { cwd: solo }).results.some((x) => x.path === path.join(solo, 'notes.md')));
    });
    assert.strictEqual(wsg(['status', 'shop/docs', 'done']).code, 0);
    const archived = wsg(['archive', 'shop/docs']);
    it('wsg archive: the task is found, archived', () => {
      assert.strictEqual(archived.code, 0, archived.all);
      const r = search(['--reset-to-base'], { cwd: shop }).results;
      assert.strictEqual(r[0].path, path.join(docs, 'notes.md'));
      assert.deepStrictEqual(r[0].task, { slug: 'docs', status: 'archived', archived: true });
    });
    const out = wsg(['move', 'shop/cart', '--out']);
    it('wsg move --out: its notes are no longer in the epic\'s search', () => {
      assert.strictEqual(out.code, 0, out.all);
      assert.ok(!search(['refunds', 'retry', 'timeouts'], { cwd: shop }).results.some((x) => x.path.startsWith(`${cart}${path.sep}`)));
      assert.strictEqual(search(['refunds', 'retry', 'timeouts'], { cwd: path.join(wsRoot, 'cart') }).results[0].path,
        path.join(wsRoot, 'cart', 'notes.md'));
    });
  }

  finished = true;
  console.log(failed === 0 ? `\n${passed} checks passed\n` : `\nfailed: ${failed}, ${passed} passed\n`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.log(`\nFAIL  ${e.stack || e}`);
  process.exitCode = 1;
});
