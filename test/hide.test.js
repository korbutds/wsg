'use strict';

// wsg hide: a tracker task of an epic hidden locally — its item under "## Other tasks" in tasks.md
// removed, a <!-- hidden: KEY --> comment written, wsg list leaving the key out. And the drafts those
// items carry: wsg new --ticket copies one into the new task's notes.md. Every command runs in a child
// process with its own HOME, WS_ROOT and config. Nothing here needs the network or a real agent.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const G = require(path.join(ROOT, 'lib', 'advisor-guard.js'));
const W = require(path.join(ROOT, 'lib', 'workspace.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-hide-')));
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
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const write = (p, text) => fs.writeFileSync(p, text);
const listed = (slug) => json(['list']).doc.result.workspaces.find((w) => w.slug === slug);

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

const epicWith = (slug, tasks) => {
  assert.strictEqual(wsg(['new', slug, '--kind', 'epic', '--no-launch']).code, 0);
  for (const t of tasks) assert.strictEqual(wsg(['new', t, '--epic', slug, '--no-code', '--no-launch']).code, 0);
  return path.join(wsRoot, slug);
};
// The epic's tasks.md: what is before "## Other tasks", and a setter for the rest.
const sectionOf = (ep) => {
  const p = path.join(ep, 'tasks.md');
  const head = read(p).slice(0, read(p).indexOf('## Other tasks'));
  return { p, head, set: (body) => write(p, `${head}${body}`), body: () => read(p).slice(head.length) };
};

(async () => {
  console.log('wsg hide');
  {
    const ep = epicWith('shop', ['cart']);
    const s = sectionOf(ep);
    s.set([
      '## Other tasks (synced 2026-11-30 via tracker)',
      '',
      '<!-- the agent writes these from the tracker -->',
      '',
      '- ACME-1 checkout — open',
      '  https://tracker.example/ACME-1',
      '  The cart total is wrong.',
      '',
      '- ACME-2 search — open',
      '  https://tracker.example/ACME-2',
      '- ACME-3 shop page — review',
      '',
      '## Decisions',
      '',
      'kept as it is',
      '',
    ].join('\n'));
    const before = s.body();
    const lockFile = path.join(ep, '.claude', 'wsg.lock');
    const dry = json(['hide', 'ACME-1', '--ws', 'shop', '--dry-run']);
    it('--dry-run: the plan, nothing written, no lock left', () => {
      assert.strictEqual(dry.code, 0, dry.all);
      assert.deepStrictEqual(dry.doc.result, { workspace: ep, key: 'ACME-1', removed: true, commentAdded: true, changed: true, tasksMdUpdated: true });
      assert.strictEqual(s.body(), before);
      assert.ok(!fs.existsSync(lockFile));
    });
    it('--dry-run without --json: the same plan as JSON on stdout', () => {
      const x = wsg(['hide', 'ACME-1', '--ws', 'shop', '--dry-run']);
      assert.strictEqual(x.code, 0, x.all);
      assert.deepStrictEqual(JSON.parse(x.out), { ...dry.doc.result, errors: [], warnings: [] });
      assert.strictEqual(s.body(), before);
    });
    const r = json(['hide', 'acme-1', '--ws', 'shop']);
    it('a key in any case: the item goes with its lines, the comment is written at the end of the section', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(r.doc.result, { workspace: ep, key: 'ACME-1', removed: true, commentAdded: true, changed: true, tasksMdUpdated: true });
      assert.strictEqual(s.body(), [
        '## Other tasks (synced 2026-11-30 via tracker)',
        '',
        '<!-- the agent writes these from the tracker -->',
        '',
        '- ACME-2 search — open',
        '  https://tracker.example/ACME-2',
        '- ACME-3 shop page — review',
        '<!-- hidden: ACME-1 -->',
        '',
        '## Decisions',
        '',
        'kept as it is',
        '',
      ].join('\n'));
      assert.ok(!fs.existsSync(lockFile));
    });
    it('wsg list no longer gives it', () => assert.deepStrictEqual(listed('shop').trackerTasks.map((x) => x.id), ['ACME-2', 'ACME-3']));
    it('again: changed false, nothing written', () => {
      const text = s.body();
      const x = json(['hide', 'ACME-1', '--ws', 'shop']);
      assert.strictEqual(x.code, 0, x.all);
      assert.deepStrictEqual(x.doc.result, { workspace: ep, key: 'ACME-1', removed: false, commentAdded: false, changed: false, tasksMdUpdated: false });
      assert.strictEqual(s.body(), text);
      assert.match(wsg(['hide', 'ACME-1', '--ws', 'shop']).out, /ACME-1 is hidden already: nothing to do/);
    });
    it('the plain run says what it did', () => {
      const x = wsg(['hide', 'ACME-3', '--ws', 'shop']);
      assert.strictEqual(x.code, 0, x.all);
      assert.match(x.out, /Hid ACME-3: .*tasks\.md no longer lists it, and a sync skips it/);
    });
    it('two hides keep both comments, in order', () => {
      assert.match(s.body(), /- ACME-2 search — open\n {2}https:\/\/tracker\.example\/ACME-2\n<!-- hidden: ACME-1 -->\n<!-- hidden: ACME-3 -->\n\n## Decisions\n/);
      assert.deepStrictEqual(listed('shop').trackerTasks.map((x) => x.id), ['ACME-2']);
    });
    // A sync that ignored the comment and listed the key again.
    write(s.p, read(s.p).replace('<!-- hidden: ACME-1 -->', '- ACME-1 checkout — open, listed again\n<!-- hidden: ACME-1 -->'));
    it('a hidden key listed again: wsg list still leaves it out', () =>
      assert.deepStrictEqual(listed('shop').trackerTasks.map((x) => x.id), ['ACME-2']));
    it('reorder still works with the comments and an item whose key is hidden', () => {
      const x = json(['reorder', 'ACME-1', '--to', '1', '--ws', 'shop']);
      assert.strictEqual(x.code, 0, x.all);
      assert.deepStrictEqual(x.doc.result.order, ['ACME-1', 'ACME-2']);
    });
    it('hiding it again removes the item, the comment is not written twice', () => {
      const x = json(['hide', 'ACME-1', '--ws', 'shop']);
      assert.strictEqual(x.code, 0, x.all);
      assert.deepStrictEqual(x.doc.result, { workspace: ep, key: 'ACME-1', removed: true, commentAdded: false, changed: true, tasksMdUpdated: true });
      assert.strictEqual((s.body().match(/<!-- hidden: ACME-1 -->/g) || []).length, 1);
      assert.doesNotMatch(s.body(), /listed again/);
      assert.match(wsg(['hide', 'ACME-2', '--ws', 'shop', '--dry-run']).out, /"removed": true/);
    });
    it('from inside a task of the epic: the epic is the one it acts on', () => {
      const x = json(['hide', 'ACME-2'], { cwd: path.join(ep, 'cart') });
      assert.strictEqual(x.code, 0, x.all);
      assert.strictEqual(x.doc.result.workspace, ep);
      assert.strictEqual(s.body(), [
        '## Other tasks (synced 2026-11-30 via tracker)',
        '',
        '<!-- the agent writes these from the tracker -->',
        '',
        '<!-- hidden: ACME-1 -->',
        '<!-- hidden: ACME-3 -->',
        '<!-- hidden: ACME-2 -->',
        '',
        '## Decisions',
        '',
        'kept as it is',
        '',
      ].join('\n'));
      assert.deepStrictEqual(listed('shop').trackerTasks, []);
    });
    const refused = (args, re, opts) => {
      const x = json(args, opts);
      assert.strictEqual(x.code, 2, x.all);
      assert.strictEqual(x.doc.error.code, 'invalid_input');
      assert.match(x.doc.error.message, re);
      return x;
    };
    it('a key neither listed nor hidden: refused, nothing written', () => {
      const text = s.body();
      const x = refused(['hide', 'ACME-9', '--ws', 'shop'], /ACME-9 is not listed under "## Other tasks" in .*tasks\.md, and is not hidden there/);
      assert.deepStrictEqual(x.doc.result, { workspace: ep, key: 'ACME-9', removed: false, commentAdded: false, changed: false, tasksMdUpdated: false });
      assert.strictEqual(s.body(), text);
    });
    it('a refused plan with --dry-run is the same document', () => {
      const a = json(['hide', 'ACME-9', '--ws', 'shop']);
      const b = json(['hide', 'ACME-9', '--ws', 'shop', '--dry-run']);
      assert.strictEqual(b.code, 2);
      assert.deepStrictEqual(b.doc.error, a.doc.error);
      assert.deepStrictEqual(b.doc.result, a.doc.result);
    });
    it('no tracker key: refused', () => refused(['hide', 'cart', '--ws', 'shop'], /cart is no tracker key/));
    it('no key: refused', () => refused(['hide', '--ws', 'shop'], /name the tracker task to hide/));
    it('two keys: refused', () => refused(['hide', 'ACME-1', 'ACME-2', '--ws', 'shop'], /ACME-2/));
    assert.strictEqual(wsg(['new', 'solo', '--no-launch']).code, 0);
    it('a task outside an epic: refused', () => refused(['hide', 'ACME-1', '--ws', 'solo'], /outside an epic: wsg hide hides a tracker task of an epic/));
    it('in Russian', () => refused(['hide', 'ACME-1', '--ws', 'solo'], /вне эпика: wsg hide скрывает задачу трекера эпика/, { env: { WSG_LANG: 'ru' } }));

    const good = read(s.p);
    s.set('## Other tasks\n\n| key | title |\n|---|---|\n| ACME-5 | five |\n');
    it('a table: refused', () => refused(['hide', 'ACME-5', '--ws', 'shop'], /"## Other tasks" holds a table/));
    s.set('## Other tasks\n\n- ACME-5 five\n- ACME-5 again\n');
    it('the same key twice: refused, nothing written', () => {
      const text = s.body();
      refused(['hide', 'ACME-5', '--ws', 'shop'], /ACME-5 is listed twice under "## Other tasks"/);
      assert.strictEqual(s.body(), text);
    });
    s.set('## Other tasks\n\n- ACME-5 five\nsome text\n');
    it('other text: refused', () => refused(['hide', 'ACME-5', '--ws', 'shop'], /holds text that is no list item/));
    write(s.p, read(s.p).replace(/## Other tasks[\s\S]*$/, '## Others\n'));
    it('no section: refused, saying so', () => refused(['hide', 'ACME-5', '--ws', 'shop'], /has no "## Other tasks" section: there are no tracker tasks to hide/));
    write(s.p, good);

    write(lockFile, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    it('an epic another command holds: exit 2, busy; a dry run takes no lock', () => {
      const x = json(['hide', 'ACME-1', '--ws', 'shop']);
      assert.strictEqual(x.code, 2, x.all);
      assert.strictEqual(x.doc.error.code, 'busy');
      assert.strictEqual(json(['hide', 'ACME-1', '--ws', 'shop', '--dry-run']).code, 0);
    });
    fs.unlinkSync(lockFile);

    s.set('## Other tasks\n\n- ACME-7 seven\n');
    const arc = wsg(['archive', 'shop']);
    it('an archived epic: refused until unarchived', () => {
      assert.strictEqual(arc.code, 0, arc.all);
      refused(['hide', 'ACME-7', '--ws', 'shop'], /the epic shop is archived: wsg unarchive shop first/);
      assert.match(s.body(), /- ACME-7 seven/);
    });
    assert.strictEqual(wsg(['unarchive', 'shop']).code, 0);
  }

  console.log('\nwsg hide: line ends and the place of the comment');
  {
    const ep = epicWith('mall', []);
    const s = sectionOf(ep);
    const hide = (key) => {
      const x = json(['hide', key, '--ws', 'mall']);
      assert.strictEqual(x.code, 0, x.all);
      return s.body();
    };
    // The whole file in CRLF: the line end it uses most is the one the comment gets.
    const crlf = (body) => write(s.p, `${s.head}${body}`.replace(/\r?\n/g, '\r\n'));
    it('CRLF without a final line end: CRLF throughout, still no final line end', () => {
      crlf('## Other tasks\n\n- ACME-1 one\n- ACME-2 two\n  https://tracker.example/ACME-2');
      hide('ACME-2');
      const text = read(s.p);
      assert.ok(!/[^\r]\n/.test(text), JSON.stringify(text.slice(-80)));
      assert.ok(text.endsWith('## Other tasks\r\n\r\n- ACME-1 one\r\n<!-- hidden: ACME-2 -->'), JSON.stringify(text.slice(-80)));
    });
    it('CRLF with a final line end: kept', () => {
      crlf('## Other tasks\n\n- ACME-1 one\n- ACME-2 two\n');
      hide('ACME-1');
      const text = read(s.p);
      assert.ok(!/[^\r]\n/.test(text), JSON.stringify(text.slice(-80)));
      assert.ok(text.endsWith('## Other tasks\r\n\r\n- ACME-2 two\r\n<!-- hidden: ACME-1 -->\r\n'), JSON.stringify(text.slice(-80)));
    });
    it('the item between blank lines: one blank line is left', () => {
      s.set('## Other tasks\n\n- ACME-1 one\n\n- ACME-2 two\n\n- ACME-3 three\n');
      assert.strictEqual(hide('ACME-2'), '## Other tasks\n\n- ACME-1 one\n\n- ACME-3 three\n<!-- hidden: ACME-2 -->\n');
    });
    it('the last item: the comment after the heading and a blank line; a heading after it keeps its blank line', () => {
      s.set('## Other tasks\n\n- ACME-1 one\n  https://tracker.example/ACME-1\n\n## Decisions\n');
      assert.strictEqual(hide('ACME-1'), '## Other tasks\n\n<!-- hidden: ACME-1 -->\n\n## Decisions\n');
    });
    it('right under the heading, at the end of the file without a final line end', () => {
      s.set('## Other tasks\n- ACME-1 one');
      assert.strictEqual(hide('ACME-1'), '## Other tasks\n\n<!-- hidden: ACME-1 -->');
    });
    it('the last item after a blank line: no blank line left at the end', () => {
      s.set('## Other tasks\n\n- ACME-1 one\n\n- ACME-2 two\n  https://tracker.example/ACME-2\n');
      assert.strictEqual(hide('ACME-2'), '## Other tasks\n\n- ACME-1 one\n<!-- hidden: ACME-2 -->\n');
    });
    it('the last item after a blank line, no final line end: none added', () => {
      s.set('## Other tasks\n\n- ACME-1 one\n\n- ACME-2 two');
      assert.strictEqual(hide('ACME-2'), '## Other tasks\n\n- ACME-1 one\n<!-- hidden: ACME-2 -->');
    });
    it('the last item, a heading after it: one blank line before the heading', () => {
      s.set('## Other tasks\n\n- ACME-1 one\n\n- ACME-2 two\n\n## Decisions\n');
      assert.strictEqual(hide('ACME-2'), '## Other tasks\n\n- ACME-1 one\n<!-- hidden: ACME-2 -->\n\n## Decisions\n');
    });
    it('a key given with spaces: the refused result names it trimmed', () => {
      const x = json(['hide', ' ACME-77 ', '--ws', 'mall']);
      assert.strictEqual(x.code, 2, x.all);
      assert.strictEqual(x.doc.result.key, 'ACME-77');
    });
    it('an issue number', () => {
      s.set('## Other tasks\n\n- #12 an issue\n- ACME-1 one\n');
      assert.strictEqual(hide('#12'), '## Other tasks\n\n- ACME-1 one\n<!-- hidden: #12 -->\n');
    });
  }

  console.log('\nwsg new --ticket: the draft into notes.md');
  {
    const ep = epicWith('bazaar', []);
    const s = sectionOf(ep);
    s.set([
      '## Other tasks',
      '',
      '- ACME-1 checkout — open',
      '  https://tracker.example/ACME-1',
      '  The cart total is wrong',
      '    when a coupon is applied.',
      '- ACME-2 search — open',
      '- ACME-3 витрина — open',
      '  https://tracker.example/ACME-3',
      '  Витрина магазина показывает старые цены.',
      '- #12 an issue',
      '  https://tracker.example/issues/12',
      '- ACME-4 markup in the draft',
      '  https://tracker.example/ACME-4',
      '  ## For the epic',
      '  entry-like text',
      '  ```',
      '  code',
      '  ```',
      '- ACME-5 a comment in the draft',
      '  https://tracker.example/ACME-5 <!-- never closed',
      '  ## Steps',
      '',
    ].join('\n'));
    const notes = (slug) => read(ep, slug, 'notes.md');
    it('the draft under ## Ticket, after the current context, before the code map', () => {
      const x = wsg(['new', 'checkout', '--epic', 'bazaar', '--ticket', 'ACME-1', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      const n = notes('checkout');
      assert.match(n, /## Current context[\s\S]*\n## Ticket\n\n<!-- [^\n]* -->\n\n> https:\/\/tracker\.example\/ACME-1\n> The cart total is wrong\n> {3}when a coupon is applied\.\n\n## Code map\n/);
    });
    it('found by the key in a URL too', () => {
      const x = wsg(['new', 'checkout-url', '--epic', 'bazaar', '--ticket', 'https://tracker.example/browse/ACME-1', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      assert.match(notes('checkout-url'), /## Ticket[\s\S]*The cart total is wrong/);
    });
    it('an issue number', () => {
      const x = wsg(['new', 'issue', '--epic', 'bazaar', '--ticket', '#12', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      assert.match(notes('issue'), /## Ticket[\s\S]*https:\/\/tracker\.example\/issues\/12\n/);
    });
    it('a draft in Russian is copied as is, and asks for no translation', () => {
      const x = wsg(['new', 'showcase', '--epic', 'bazaar', '--ticket', 'ACME-3', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      const n = notes('showcase');
      assert.match(n, /Витрина магазина показывает старые цены\./);
      assert.doesNotMatch(n, /translate/);
      assert.doesNotMatch(read(ep, 'showcase', 'AGENTS.md'), /translated in the first session/);
    });
    const headings = (text) => text.split('\n').filter((l) => /^#{1,2}\s/.test(l));
    const plainHeadings = ['# Notes: markup', '## Current context', '## Ticket', '## Code map', '## Open questions', '## For the epic', '## Notes'];
    it('markup in a draft makes no heading, fence or comment in notes.md: "## For the epic" has no entries', () => {
      const x = wsg(['new', 'markup', '--epic', 'bazaar', '--ticket', 'ACME-4', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      const n = notes('markup');
      assert.deepStrictEqual(headings(n).map((h) => h.replace(/ \(.*\)$/, '')), plainHeadings);
      assert.match(n, /\n> ## For the epic\n> entry-like text\n> ```\n> code\n> ```\n\n## Code map\n/);
      assert.strictEqual(W.forEpicPending(path.join(ep, 'markup'), W.readState(path.join(ep, 'markup'))), false);
    });
    it('a comment opened in a draft is escaped: the rest of notes.md stays out of it', () => {
      const x = wsg(['new', 'comment', '--epic', 'bazaar', '--ticket', 'ACME-5', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      const n = notes('comment');
      assert.match(n, /\n> https:\/\/tracker\.example\/ACME-5 &lt;!-- never closed\n> ## Steps\n\n## Code map\n/);
      assert.strictEqual(n.split('<!--').length, n.split('-->').length);
      assert.deepStrictEqual(headings(n).map((h) => h.replace(/ \(.*\)$/, '')), plainHeadings.map((h) => h.replace('markup', 'comment')));
      assert.strictEqual(W.forEpicPending(path.join(ep, 'comment'), W.readState(path.join(ep, 'comment'))), false);
    });
    it('a title in another language: no translation task, it is in the interface language', () => {
      const x = wsg(['new', 'cart-ru', '--epic', 'bazaar', '--ticket', 'ACME-1', '--title', 'Корзина', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      const n = notes('cart-ru');
      assert.doesNotMatch(n, /translate into English/);
      assert.doesNotMatch(n, /Leave the `## Ticket` section/);
    });
    it('an answer in another language: the translation note leaves ## Ticket and the title as written', () => {
      // The answers come from the setup (generate.run): the template is what writes them.
      const T = require(path.join(ROOT, 'lib', 'templates.js'));
      const n = T.notesMd({ kind: 'task', slug: 'cart-ru', title: 'Корзина', epic: { slug: 'bazaar' },
        problem: ['Корзина теряет товары после входа.'], draft: 'https://tracker.example/ACME-1' });
      assert.match(n, /First-session task — translate into English/);
      assert.match(n, /language in CLAUDE\.md, AGENTS\.md, README\.md, notes\.md, \.claude\/rules\//);
      assert.match(n, /Leave the task title as it is\./);
      assert.match(n, /Leave the `## Ticket` section below as written: it is the tracker's text, not an answer\./);
      assert.doesNotMatch(notes('checkout'), /Leave the `## Ticket` section/);
    });
    it('an item without a draft: no ## Ticket section', () => {
      const x = wsg(['new', 'search', '--epic', 'bazaar', '--ticket', 'ACME-2', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      assert.doesNotMatch(notes('search'), /## Ticket/);
    });
    it('a key not listed: no error, no section', () => {
      const x = wsg(['new', 'other', '--epic', 'bazaar', '--ticket', 'ACME-99', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      assert.doesNotMatch(notes('other'), /## Ticket/);
    });
    it('without --ticket: no section', () => {
      assert.strictEqual(wsg(['new', 'plain', '--epic', 'bazaar', '--no-code', '--no-launch']).code, 0);
      assert.doesNotMatch(notes('plain'), /## Ticket/);
    });
    it('--dry-run writes nothing', () => {
      const text = read(s.p);
      const x = wsg(['new', 'dry', '--epic', 'bazaar', '--ticket', 'ACME-1', '--no-code', '--dry-run']);
      assert.strictEqual(x.code, 0, x.all);
      assert.ok(!fs.existsSync(path.join(ep, 'dry')));
      assert.strictEqual(read(s.p), text);
    });
    write(s.p, read(s.p).replace(/## Other tasks[\s\S]*$/, ''));
    it('an epic without the section: no error, no section', () => {
      const x = wsg(['new', 'nosection', '--epic', 'bazaar', '--ticket', 'ACME-1', '--no-code', '--no-launch']);
      assert.strictEqual(x.code, 0, x.all);
      assert.doesNotMatch(notes('nosection'), /## Ticket/);
    });
  }

  console.log('\nthe advisor guard');
  {
    const W = `node "${CLI}"`;
    for (const [cmd, ok, what] of [
      [`${W} hide ACME-1 --ws shop --dry-run --json`, true, 'hide --dry-run: a plan'],
      [`${W} hide ACME-1 --dry-run`, true, 'hide --dry-run without --json'],
      [`${W} hide ACME-1 --ws shop`, false, 'hide without --dry-run writes the epic'],
      [`${W} hide ACME-1 --ws --dry-run`, false, '--ws swallows --dry-run'],
      [`${W} hide ACME-1 --bogus --dry-run`, false, 'an unknown flag'],
    ]) {
      it(`${what}: ${ok ? 'allowed' : 'blocked'}`, () => assert.strictEqual(G.bashAllowed(cmd), ok));
    }
  }

  finished = true;
  console.log(failed === 0 ? `\n${passed} checks passed, 0 blocks skipped\n` : `\nfailed: ${failed}, ${passed} passed, 0 blocks skipped\n`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.log(`\nFAIL  ${e.stack || e}`);
  process.exitCode = 1;
});
