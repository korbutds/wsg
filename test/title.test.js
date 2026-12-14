'use strict';

// wsg title: a task's title in its state, the template headings of its files and its epic's tasks.md
// (lib/queue.js planTitle, bin/cli.js queueCommand). Every command runs in a child process with its
// own HOME, WS_ROOT and config. Nothing here needs the network or a real agent.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const Q = require(path.join(ROOT, 'lib', 'queue.js'));
const G = require(path.join(ROOT, 'lib', 'generate.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-title-')));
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
const stateFile = (ws) => path.join(ws, '.claude', 'wsg.json');
const readState = (ws) => JSON.parse(fs.readFileSync(stateFile(ws), 'utf8'));
const writeState = (ws, state) => fs.writeFileSync(stateFile(ws), `${JSON.stringify(state, null, 2)}\n`);
const read = (ws, rel) => fs.readFileSync(path.join(ws, rel));
const write = (ws, rel, body) => fs.writeFileSync(path.join(ws, rel), body);
const noLock = (ws) => !fs.existsSync(path.join(ws, '.claude', 'wsg.lock'));
const FILES = Object.keys(Q.TITLE_HEADINGS);
const firstLine = (ws, rel) => read(ws, rel).toString('utf8').split('\n')[0];
const heading = (slug, rel, title, lang = 'en') => Q.TITLE_HEADINGS[rel](slug, lang) + title;
// Every file under a directory, as bytes and mtimes: what a command that writes nothing leaves as it is.
const snapshot = (dir) => {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[path.relative(dir, p)] = { body: fs.readFileSync(p).toString('base64'), mtime: fs.statSync(p).mtimeMs };
    }
  };
  walk(dir);
  return out;
};
// Each file without its first line: what a rename must leave as it is.
const rests = (ws) => Object.fromEntries(FILES.map((rel) => {
  const b = read(ws, rel);
  const nl = b.indexOf(0x0a);
  return [rel, nl === -1 ? '' : b.subarray(nl).toString('base64')];
}));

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

(async () => {
  assert.strictEqual(wsg(['new', 'shop', '--kind', 'epic', '--no-launch']).code, 0);
  const ep = path.join(wsRoot, 'shop');
  const newTask = (slug, extra = []) => {
    const r = wsg(['new', slug, '--epic', 'shop', '--no-code', '--spec', '--no-launch', ...extra]);
    assert.strictEqual(r.code, 0, r.all);
    return path.join(ep, slug);
  };

  console.log('the heading table and the templates');
  {
    const pay = newTask('pay', ['--title', 'Pay the bill']);
    const bare = newTask('bare');
    it('wsg new writes each file of TITLE_HEADINGS with its heading and the title', () => {
      for (const rel of FILES) assert.strictEqual(firstLine(pay, rel), heading('pay', rel, 'Pay the bill'), rel);
    });
    it('a task made without --title has the slug in its headings', () => {
      for (const rel of FILES) assert.strictEqual(firstLine(bare, rel), heading('bare', rel, 'bare'), rel);
    });
  }

  console.log('reading');
  {
    const pay = path.join(ep, 'pay');
    it('prints the title alone on stdout', () => {
      const r = wsg(['title', 'shop/pay']);
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.out, 'Pay the bill\n');
    });
    it('--json: the title, changed false, nothing written, no lock', () => {
      const before = snapshot(pay);
      const r = json(['title', 'shop/pay']);
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(r.doc.result, {
        workspace: pay, task: 'pay', epic: 'shop', title: 'Pay the bill', previousTitle: 'Pay the bill',
        changed: false, files: [], tasksMdUpdated: false,
      });
      assert.deepStrictEqual(snapshot(pay), before);
      assert.ok(noLock(pay));
    });
    it('by a path and from inside the task', () => {
      assert.strictEqual(wsg(['title', pay]).out, 'Pay the bill\n');
      assert.strictEqual(wsg(['title', '.'], { cwd: pay }).out, 'Pay the bill\n');
    });
    const bare = path.join(ep, 'bare');
    const { title: _t, ...noTitle } = readState(bare);
    writeState(bare, noTitle);
    it('a task without a title reads its slug; previousTitle null', () => {
      assert.strictEqual(wsg(['title', 'shop/bare']).out, 'bare\n');
      const r = json(['title', 'shop/bare']);
      assert.strictEqual(r.doc.result.title, 'bare');
      assert.strictEqual(r.doc.result.previousTitle, null);
    });
    it('a task without a title given its slug: changed false, nothing written', () => {
      const before = snapshot(bare);
      const tasks = read(ep, 'tasks.md');
      const r = json(['title', 'shop/bare', 'bare']);
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.changed, false);
      assert.deepStrictEqual(snapshot(bare), before);
      assert.deepStrictEqual(read(ep, 'tasks.md'), tasks);
    });
    it('no task named, an epic, three words: invalid input', () => {
      assert.strictEqual(wsg(['title']).code, 2);
      const e = json(['title', 'shop']);
      assert.strictEqual(e.code, 2, e.all);
      assert.match(e.doc.error.message, /is an epic: wsg title renames a task/);
      assert.strictEqual(e.doc.result, null);
      assert.strictEqual(wsg(['title', 'shop/pay', 'a', 'b']).code, 2);
    });
  }

  console.log('setting');
  {
    const pay = path.join(ep, 'pay');
    const restBefore = rests(pay);
    const title = 'Смена "названия" — тест';
    const r = json(['title', 'shop/pay', title]);
    it('changes the state, every heading and tasks.md; no lock left', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(r.doc.result, {
        workspace: pay, task: 'pay', epic: 'shop', title, previousTitle: 'Pay the bill',
        changed: true, files: FILES, tasksMdUpdated: true,
      });
      assert.deepStrictEqual(r.doc.warnings, []);
      assert.strictEqual(readState(pay).title, title);
      for (const rel of FILES) assert.strictEqual(firstLine(pay, rel), heading('pay', rel, title), rel);
      assert.match(read(ep, 'tasks.md').toString('utf8'), /`pay\/` TASK-0001 — Смена "названия" — тест/);
      assert.ok(noLock(pay) && noLock(ep));
    });
    it('Cyrillic, quotes and the dash are UTF-8 bytes as given', () => {
      const expected = Buffer.from(`# Notes: ${title}`, 'utf8');
      assert.deepStrictEqual(read(pay, 'notes.md').subarray(0, expected.length), expected);
      assert.ok(fs.readFileSync(stateFile(pay)).includes(Buffer.from(title.replace(/"/g, '\\"'), 'utf8')));
    });
    it('the rest of every file stays byte for byte', () => assert.deepStrictEqual(rests(pay), restBefore));
    it('wsg list --json gives the new title', () => {
      const list = json(['list']).doc.result.workspaces.find((w) => w.slug === 'shop');
      assert.strictEqual(list.tasks.find((x) => x.slug === 'pay').title, title);
    });
    it('the slug and the directory stay', () => {
      assert.strictEqual(readState(pay).slug, 'pay');
      assert.ok(fs.existsSync(pay));
    });
    it('the same title: changed false, no file rewritten', () => {
      const before = snapshot(pay);
      const tasks = fs.statSync(path.join(ep, 'tasks.md')).mtimeMs;
      const same = json(['title', 'shop/pay', `  ${title} `]);
      assert.strictEqual(same.code, 0, same.all);
      assert.strictEqual(same.doc.result.changed, false);
      assert.deepStrictEqual(same.doc.result.files, []);
      assert.deepStrictEqual(snapshot(pay), before);
      assert.strictEqual(fs.statSync(path.join(ep, 'tasks.md')).mtimeMs, tasks);
      const plain = wsg(['title', 'shop/pay', title]);
      assert.strictEqual(plain.code, 0, plain.all);
      assert.match(plain.all, /already, nothing changed/);
    });
    it('without --json: old and new title, the files, tasks.md', () => {
      const p = wsg(['title', 'shop/pay', 'Pay']);
      assert.strictEqual(p.code, 0, p.all);
      assert.match(p.all, /pay: "Смена "названия" — тест" -> "Pay"/);
      assert.match(p.all, /Headings updated: AGENTS\.md, CLAUDE\.md/);
      assert.match(p.all, /tasks\.md/);
    });
    it('trailing spaces and a final newline are trimmed', () => {
      assert.strictEqual(json(['title', 'shop/pay', '  Pay it\n']).code, 0);
      assert.strictEqual(readState(pay).title, 'Pay it');
      assert.strictEqual(firstLine(pay, 'AGENTS.md'), '# Pay it');
    });
    it('a title that starts with "-" goes after --; bare it is an unknown flag', () => {
      const before = snapshot(pay);
      const bad = wsg(['title', 'shop/pay', '-x']);
      assert.strictEqual(bad.code, 2, bad.all);
      assert.deepStrictEqual(snapshot(pay), before);
      const ok = wsg(['title', 'shop/pay', '--json', '--', '-x']);
      assert.strictEqual(ok.code, 0, ok.all);
      assert.strictEqual(readState(pay).title, '-x');
      assert.strictEqual(firstLine(pay, 'notes.md'), '# Notes: -x');
    });
    it('a done task is renamed', () => {
      assert.strictEqual(wsg(['close', 'shop/pay']).code, 0);
      const d = json(['title', 'shop/pay', 'Paid']);
      assert.strictEqual(d.code, 0, d.all);
      assert.strictEqual(readState(pay).title, 'Paid');
      assert.strictEqual(readState(pay).status, 'done');
      const line = read(ep, 'tasks.md').toString('utf8').split('\n').find((l) => l.includes('`pay/`'));
      assert.match(line, /`pay\/` TASK-0001 — Paid/);
    });
    it('a task without a title: the slug headings are replaced', () => {
      const bare = path.join(ep, 'bare');
      const b = json(['title', 'shop/bare', 'Bare task']);
      assert.strictEqual(b.code, 0, b.all);
      assert.strictEqual(b.doc.result.previousTitle, null);
      assert.deepStrictEqual(b.doc.result.files, FILES);
      for (const rel of FILES) assert.strictEqual(firstLine(bare, rel), heading('bare', rel, 'Bare task'), rel);
    });
  }

  console.log('headings edited by hand');
  {
    const cart = newTask('cart', ['--title', 'Cart']);
    write(cart, 'notes.md', Buffer.concat([Buffer.from('# My notes on the cart\n'), read(cart, 'notes.md').subarray(read(cart, 'notes.md').indexOf(0x0a) + 1)]));
    const notes = read(cart, 'notes.md');
    const agents = read(cart, 'AGENTS.md');
    const crlf = Buffer.concat([Buffer.from('# Cart\r\n'), agents.subarray(agents.indexOf(0x0a) + 1)]);
    write(cart, 'AGENTS.md', crlf);
    fs.unlinkSync(path.join(cart, 'spec.md'));
    const r = json(['title', 'shop/cart', 'Basket']);
    it('a first line edited by hand is kept, with a warning that names it; the rest change', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(read(cart, 'notes.md'), notes);
      assert.ok(r.doc.warnings.some((w) => /notes\.md: first line differs/.test(w)), JSON.stringify(r.doc.warnings));
      assert.ok(!r.doc.result.files.includes('notes.md'));
      assert.strictEqual(readState(cart).title, 'Basket');
      assert.strictEqual(firstLine(cart, 'CLAUDE.md'), '# Basket');
    });
    it('without --json the warning names the file too; --dry-run lists it', () => {
      const p = wsg(['title', 'shop/cart', 'Cart again']);
      assert.strictEqual(p.code, 0, p.all);
      assert.match(p.all, /notes\.md: first line differs/);
      const d = json(['title', 'shop/cart', 'Basket', '--dry-run']);
      assert.ok(d.doc.warnings.some((w) => /notes\.md: first line differs/.test(w)));
      assert.strictEqual(json(['title', 'shop/cart', 'Basket']).code, 0);
    });
    it('a CRLF first line keeps its CRLF', () => {
      assert.deepStrictEqual(read(cart, 'AGENTS.md'), Buffer.concat([Buffer.from('# Basket\r\n'), agents.subarray(agents.indexOf(0x0a) + 1)]));
    });
    it('a missing file is skipped without a warning', () => {
      assert.ok(!r.doc.result.files.includes('spec.md'));
      assert.ok(!r.doc.warnings.some((w) => /spec\.md/.test(w)));
      assert.ok(!fs.existsSync(path.join(cart, 'spec.md')));
    });
    it('another heading file that is a symbolic link: invalid input, the same with --dry-run, nothing written', () => {
      const target = path.join(tmp, 'checklist-target.md');
      fs.writeFileSync(target, '# Checklist: Basket\n');
      const saved = read(cart, 'checklist.md');
      fs.unlinkSync(path.join(cart, 'checklist.md'));
      fs.symlinkSync(target, path.join(cart, 'checklist.md'));
      try {
        const before = snapshot(cart);
        const s = json(['title', 'shop/cart', 'Other']);
        const d = json(['title', 'shop/cart', 'Other', '--dry-run']);
        assert.strictEqual(s.code, 2, s.all);
        assert.strictEqual(s.doc.error.code, 'invalid_input');
        assert.deepStrictEqual(d.doc.error, s.doc.error);
        assert.deepStrictEqual(snapshot(cart), before);
        assert.strictEqual(fs.readFileSync(target, 'utf8'), '# Checklist: Basket\n');
        assert.strictEqual(readState(cart).title, 'Basket');
      } finally {
        fs.unlinkSync(path.join(cart, 'checklist.md'));
        fs.writeFileSync(path.join(cart, 'checklist.md'), saved);
      }
    });
    it('a plan.md that is a symbolic link is left as it is, with a warning', () => {
      const target = path.join(tmp, 'plan-target.md');
      fs.writeFileSync(target, '# Plan: Basket\n');
      fs.unlinkSync(path.join(cart, 'plan.md'));
      fs.symlinkSync(target, path.join(cart, 'plan.md'));
      const l = json(['title', 'shop/cart', 'Trolley']);
      assert.strictEqual(l.code, 0, l.all);
      assert.ok(l.doc.warnings.some((w) => /plan\.md: symbolic link/.test(w)));
      assert.strictEqual(fs.readFileSync(target, 'utf8'), '# Plan: Basket\n');
    });
  }

  console.log('refused');
  {
    const pay = path.join(ep, 'pay');
    for (const [name, value] of [['empty', ''], ['spaces', '   '], ['two lines', 'a\nb'], ['CR', 'a\rb']]) {
      const before = snapshot(pay);
      const tasks = read(ep, 'tasks.md');
      const r = json(['title', 'shop/pay', value]);
      const d = json(['title', 'shop/pay', value, '--dry-run']);
      it(`a title ${name}: invalid input, rollback none, nothing written; the same with --dry-run`, () => {
        assert.strictEqual(r.code, 2, r.all);
        assert.strictEqual(r.doc.error.code, 'invalid_input');
        assert.strictEqual(r.doc.error.rollback, 'none');
        assert.match(r.doc.error.message, /empty|one line/);
        assert.deepStrictEqual(d.doc.error, r.doc.error);
        assert.deepStrictEqual(d.doc.result, r.doc.result);
        assert.deepStrictEqual(snapshot(pay), before);
        assert.deepStrictEqual(read(ep, 'tasks.md'), tasks);
      });
    }
    it('--dry-run without --json and an error: exit 2, the plan with the error, nothing written', () => {
      const before = snapshot(pay);
      const d = wsg(['title', 'shop/pay', '', '--dry-run']);
      assert.strictEqual(d.code, 2, d.all);
      const plan = JSON.parse(d.out);
      assert.match(plan.errors[0], /the title is empty/);
      assert.strictEqual(plan.changed, false);
      assert.deepStrictEqual(snapshot(pay), before);
    });
    it('an empty title without --json: exit 2, the error on stderr, nothing written', () => {
      const before = snapshot(pay);
      const r = wsg(['title', 'shop/pay', ' ']);
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.err, /the title is empty/);
      assert.deepStrictEqual(snapshot(pay), before);
    });
    it('an epic given a title: invalid input, nothing written, with --dry-run too', () => {
      const before = snapshot(ep);
      for (const args of [['title', 'shop', 'X'], ['title', 'shop', 'X', '--dry-run']]) {
        const r = json(args);
        assert.strictEqual(r.code, 2, r.all);
        assert.match(r.doc.error.message, /is an epic/);
      }
      assert.deepStrictEqual(snapshot(ep), before);
    });
    it('an empty title in the state counts as none: the slug', () => {
      const st = readState(pay);
      writeState(pay, { ...st, title: '' });
      try {
        assert.strictEqual(wsg(['title', 'shop/pay']).out, 'pay\n');
        assert.strictEqual(json(['title', 'shop/pay']).doc.result.previousTitle, null);
      } finally { writeState(pay, st); }
    });

    const st = readState(pay);
    writeState(pay, { ...st, version: 4, status: 'archived', archive: { date: '2026-12-01', previous: { status: 'done', closed: '2026-11-30' }, sources: [] } });
    const before = snapshot(pay);
    const arch = json(['title', 'shop/pay', 'Other']);
    const archDry = json(['title', 'shop/pay', 'Other', '--dry-run']);
    const archRead = wsg(['title', 'shop/pay']);
    it('an archived task: its title reads, a change is refused, nothing written', () => {
      assert.strictEqual(arch.code, 2, arch.all);
      assert.match(arch.doc.error.message, /is archived: its title is frozen/);
      assert.deepStrictEqual(archDry.doc.error, arch.doc.error);
      assert.strictEqual(archRead.code, 0, archRead.all);
      assert.strictEqual(archRead.out, 'Paid\n');
      assert.deepStrictEqual(snapshot(pay), before);
    });
    writeState(pay, st);

    const old = newTask('old', ['--title', 'Old']);
    assert.strictEqual(wsg(['close', 'shop/old']).code, 0);
    const archived = json(['archive', 'shop/old']);
    const oldBefore = snapshot(old);
    const oldSet = json(['title', 'shop/old', 'New']);
    it('a task archived by wsg archive: its title reads, a change is refused, nothing written', () => {
      assert.strictEqual(archived.code, 0, archived.all);
      assert.strictEqual(oldSet.code, 2, oldSet.all);
      assert.match(oldSet.doc.error.message, /is archived: its title is frozen/);
      assert.strictEqual(wsg(['title', 'shop/old']).out, 'Old\n');
      assert.deepStrictEqual(snapshot(old), oldBefore);
    });
  }

  console.log('locks');
  {
    const pay = path.join(ep, 'pay');
    const held = JSON.stringify({ pid: process.pid, time: new Date().toISOString() });
    for (const [what, dir] of [['the task', pay], ['the epic', ep]]) {
      const lockFile = path.join(dir, '.claude', 'wsg.lock');
      fs.writeFileSync(lockFile, held);
      const before = snapshot(pay);
      const busy = json(['title', 'shop/pay', 'Locked']);
      const r = json(['title', 'shop/pay']);
      const d = json(['title', 'shop/pay', 'Locked', '--dry-run']);
      const after = snapshot(pay);
      fs.unlinkSync(lockFile);
      it(`${what}'s lock held: busy, exit 2, nothing written; a read and a dry run take none`, () => {
        assert.strictEqual(busy.code, 2, busy.all);
        assert.strictEqual(busy.doc.error.code, 'busy');
        assert.deepStrictEqual(after, before);
        assert.strictEqual(r.code, 0, r.all);
        assert.strictEqual(d.code, 0, d.all);
      });
    }
  }

  console.log('--dry-run');
  {
    const pay = path.join(ep, 'pay');
    const before = snapshot(pay);
    const tasks = read(ep, 'tasks.md');
    const d = json(['title', 'shop/pay', 'Planned', '--dry-run']);
    const p = wsg(['title', 'shop/pay', 'Planned', '--dry-run']);
    it('--dry-run --json: the plan with its files, nothing written, no lock', () => {
      assert.strictEqual(d.code, 0, d.all);
      assert.strictEqual(d.doc.dryRun, true);
      assert.strictEqual(d.doc.result.title, 'Planned');
      assert.strictEqual(d.doc.result.changed, true);
      assert.deepStrictEqual(d.doc.result.files, FILES);
      assert.strictEqual(d.doc.result.tasksMdUpdated, true);
      assert.deepStrictEqual(snapshot(pay), before);
      assert.deepStrictEqual(read(ep, 'tasks.md'), tasks);
      assert.ok(noLock(pay) && noLock(ep));
    });
    it('--dry-run: the plan as JSON with errors and warnings', () => {
      assert.strictEqual(p.code, 0, p.all);
      const plan = JSON.parse(p.out);
      assert.deepStrictEqual(plan.files, FILES);
      assert.deepStrictEqual(plan.errors, []);
      assert.deepStrictEqual(snapshot(pay), before);
    });
  }

  console.log('a task without an epic');
  {
    assert.strictEqual(wsg(['new', 'solo', '--no-code', '--no-launch', '--title', 'Solo']).code, 0);
    const solo = path.join(wsRoot, 'solo');
    const r = json(['title', 'solo', 'Solo work']);
    it('renamed: the state and the headings, no tasks.md', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.epic, null);
      assert.strictEqual(r.doc.result.tasksMdUpdated, false);
      assert.strictEqual(readState(solo).title, 'Solo work');
      assert.deepStrictEqual(r.doc.result.files, FILES.filter((rel) => rel !== 'spec.md'));
      for (const rel of r.doc.result.files) assert.strictEqual(firstLine(solo, rel), heading('solo', rel, 'Solo work'), rel);
      assert.strictEqual(wsg(['title', 'solo']).out, 'Solo work\n');
    });
  }

  console.log('rollback');
  {
    const pay = path.join(ep, 'pay');
    if (process.getuid && process.getuid() === 0) console.log('  skip  as root a file without write permission is still writable');
    else {
      const before = snapshot(pay);
      fs.chmodSync(stateFile(pay), 0o444);
      let r;
      try { r = json(['title', 'shop/pay', 'Never']); } finally { fs.chmodSync(stateFile(pay), 0o644); }
      it('a state write that fails: step_failed, exit 1, rollback none, nothing changed', () => {
        assert.strictEqual(r.code, 1, r.all);
        assert.strictEqual(r.doc.error.code, 'step_failed');
        assert.strictEqual(r.doc.error.rollback, 'none');
        const after = snapshot(pay);
        for (const k of Object.keys(before)) assert.strictEqual(after[k].body, before[k].body, k);
      });
    }
    const plan = Q.planTitle(pay, readState(pay), 'Half done');
    const saved = FILES.map((rel) => read(pay, rel));
    const oldState = fs.readFileSync(stateFile(pay));
    const oldTasks = read(ep, 'tasks.md');
    const writeOwned = G.writeOwned;
    let failure;
    try {
      G.writeOwned = (...params) => {
        if (params[1] === 'notes.md') throw new Error('injected heading write failure');
        return writeOwned(...params);
      };
      await Q.applyQueue(pay, plan);
    } catch (e) {
      failure = e;
    } finally {
      G.writeOwned = writeOwned;
    }
    it('a heading write that fails midway: rollback done, the state and every heading as before', () => {
      assert.deepStrictEqual(plan.errors, []);
      assert.ok(plan.files.includes('notes.md') && plan.files.indexOf('notes.md') > 0);
      assert.strictEqual(failure?.rollback, 'done');
      assert.strictEqual(plan.rollingBack, 'title.rollingBack');
      assert.deepStrictEqual(fs.readFileSync(stateFile(pay)), oldState);
      assert.deepStrictEqual(read(ep, 'tasks.md'), oldTasks);
      assert.deepStrictEqual(FILES.map((rel) => read(pay, rel)), saved);
    });
  }

  console.log('a task in Russian');
  {
    const ru = { env: { WSG_LANG: 'ru' } };
    const r = wsg(['new', 'pay-ru', '--epic', 'shop', '--no-code', '--spec', '--no-launch'], ru);
    assert.strictEqual(r.code, 0, r.all);
    const ws = path.join(ep, 'pay-ru');
    it('wsg new with ru writes each file of TITLE_HEADINGS with the Russian heading', () => {
      for (const rel of FILES) assert.strictEqual(firstLine(ws, rel), heading('pay-ru', rel, 'pay-ru', 'ru'), rel);
      assert.strictEqual(firstLine(ws, 'checklist.md'), '# Чек-лист: pay-ru');
      assert.strictEqual(firstLine(ws, 'spec.md'), '# Спека: pay-ru');
      assert.strictEqual(firstLine(ws, 'plan.md'), '# План: pay-ru');
    });
    it('wsg title, run in English, keeps the Russian headings', () => {
      const t = wsg(['title', 'shop/pay-ru', 'Оплата счета']);
      assert.strictEqual(t.code, 0, t.all);
      assert.strictEqual(firstLine(ws, 'checklist.md'), '# Чек-лист: Оплата счета');
      assert.strictEqual(firstLine(ws, 'spec.md'), '# Спека: Оплата счета');
      assert.strictEqual(firstLine(ws, 'plan.md'), '# План: Оплата счета');
      assert.strictEqual(readState(ws).title, 'Оплата счета');
    });
    const old = newTask('pay-old');
    writeState(old, { ...readState(old), lang: 'ru' });
    it('a task with lang ru and the old English headings is renamed too, its headings kept English', () => {
      const t = wsg(['title', 'shop/pay-old', 'Старая оплата']);
      assert.strictEqual(t.code, 0, t.all);
      assert.doesNotMatch(t.all, /first line differs/);
      assert.strictEqual(firstLine(old, 'checklist.md'), '# Checklist: Старая оплата');
      assert.strictEqual(firstLine(old, 'spec.md'), '# Spec: Старая оплата');
      assert.strictEqual(firstLine(old, 'plan.md'), '# Plan: Старая оплата');
    });
  }

  console.log('help');
  {
    it('wsg title --help in English and Russian', () => {
      const en = wsg(['title', '--help']);
      assert.strictEqual(en.code, 0, en.all);
      assert.match(en.out, /^wsg title <task> \["<title>"\]/m);
      assert.match(en.out, /--dry-run/);
      const ru = wsg(['title', '--help'], { env: { WSG_LANG: 'ru' } });
      assert.strictEqual(ru.code, 0, ru.all);
      assert.match(ru.out, /^wsg title <задача> \["<название>"\]/m);
      assert.match(ru.out, /Показать название задачи/);
    });
    it('the general help lists wsg title', () => {
      assert.match(wsg(['--help']).out, /wsg title <task>/);
      assert.match(wsg(['--help'], { env: { WSG_LANG: 'ru' } }).out, /wsg title <задача>/);
    });
  }

  finished = true;
  console.log(failed === 0 ? `\n${passed} checks passed, 0 blocks skipped\n` : `\nfailed: ${failed}, ${passed} passed, 0 blocks skipped\n`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.log(`\nFAIL  ${e.stack || e}`);
  process.exitCode = 1;
});
