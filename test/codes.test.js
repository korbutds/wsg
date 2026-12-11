'use strict';

// Task codes TASK-NNNN (lib/codes.js, bin/cli.js cmdCodes): given by wsg new --epic and wsg codes,
// kept through title, status, wave and archive, dropped or renewed by wsg move, shown by wsg list,
// wsg next, tasks.md and wsg check. Every command runs in a child process with its own HOME, WS_ROOT
// and config. Nothing here needs the network or a real agent.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const W = require(path.join(ROOT, 'lib', 'workspace.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-codes-')));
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
const noLock = (ws) => !fs.existsSync(path.join(ws, '.claude', 'wsg.lock'));
const tasksBlock = (ep) => {
  const text = fs.readFileSync(path.join(ep, 'tasks.md'), 'utf8');
  return text.slice(text.indexOf('<!-- wsg:tasks -->'), text.indexOf('<!-- /wsg:tasks -->'));
};
const without = (obj, ...keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
// A task as made before codes: no code, a created date given.
const uncode = (ws, created) => writeState(ws, { ...without(readState(ws), 'code'), ...(created ? { created } : {}) });
const resetCounter = (ep) => writeState(ep, without(readState(ep), 'nextCode'));
const listEntry = (epic, slug) => {
  const e = json(['list']).doc.result.workspaces.find((w) => w.slug === epic);
  return slug ? e.tasks.find((x) => x.slug === slug) : e;
};
// Another command's lock, by this live process.
const hold = (ws) => {
  const file = path.join(ws, '.claude', 'wsg.lock');
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
  return () => fs.rmSync(file, { force: true });
};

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
  const newEpic = (slug) => {
    const r = wsg(['new', slug, '--kind', 'epic', '--no-launch']);
    assert.strictEqual(r.code, 0, r.all);
    return path.join(wsRoot, slug);
  };
  const newTask = (epic, slug, extra = []) => {
    const r = wsg(['new', slug, '--epic', epic, '--no-code', '--no-launch', ...extra]);
    assert.strictEqual(r.code, 0, r.all);
    return path.join(wsRoot, epic, slug);
  };

  console.log('the code itself');
  {
    it('codeOf pads to 4 digits, 5 past 9999; codeNumber reads only what codeOf writes', () => {
      assert.strictEqual(W.codeOf(1), 'TASK-0001');
      assert.strictEqual(W.codeOf(42), 'TASK-0042');
      assert.strictEqual(W.codeOf(10000), 'TASK-10000');
      assert.strictEqual(W.codeNumber('TASK-0042'), 42);
      assert.strictEqual(W.codeNumber('TASK-10000'), 10000);
      for (const bad of ['TASK-1', 'TASK-0000', 'TASK-00001', 'task-0001', 'TASK-12a4', 'ACME-0001', 1, null]) assert.strictEqual(W.codeNumber(bad), null, String(bad));
    });
  }

  console.log('new tasks');
  const shop = newEpic('shop');
  {
    const r = json(['new', 'cart', '--epic', 'shop', '--no-code', '--no-launch']);
    const cart = path.join(shop, 'cart');
    it('the first task of an epic gets TASK-0001, in the state and the result', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.code, 'TASK-0001');
      assert.strictEqual(readState(cart).code, 'TASK-0001');
    });
    it('the code sits right after the epic link in the state', () => {
      const keys = Object.keys(readState(cart));
      assert.strictEqual(keys[keys.indexOf('epic') + 1], 'code');
    });
    it('the epic counter moves to 2', () => assert.strictEqual(readState(shop).nextCode, 2));
    it('the next task gets TASK-0002, the counter 3; the text output says the code', () => {
      const p = wsg(['new', 'pay', '--epic', 'shop', '--no-code', '--no-launch']);
      assert.strictEqual(p.code, 0, p.all);
      assert.match(p.out, /Code: TASK-0002/);
      assert.strictEqual(readState(path.join(shop, 'pay')).code, 'TASK-0002');
      assert.strictEqual(readState(shop).nextCode, 3);
      assert.ok(noLock(shop));
    });
    it('a task with a ticket: the code after the ticket in the state', () => {
      const t = newTask('shop', 'ship', ['--ticket', 'ACME-7']);
      const s = readState(t);
      assert.strictEqual(s.code, 'TASK-0003');
      const keys = Object.keys(s);
      assert.strictEqual(keys[keys.indexOf('ticket') + 1], 'code');
    });
    it('a task outside an epic has none: code null in the result, no key in the state', () => {
      const solo = json(['new', 'solo', '--no-code', '--no-launch']);
      assert.strictEqual(solo.code, 0, solo.all);
      assert.strictEqual(solo.doc.result.code, null);
      assert.strictEqual(readState(path.join(wsRoot, 'solo')).code, undefined);
    });
    it('a number is never given again: the task with the highest code deleted, the next gets the one after', () => {
      fs.rmSync(path.join(shop, 'ship'), { recursive: true, force: true });
      const t = newTask('shop', 'refund');
      assert.strictEqual(readState(t).code, 'TASK-0004');
      assert.strictEqual(readState(shop).nextCode, 5);
    });
    it('a counter behind the codes given (a hand edit) does not repeat one', () => {
      writeState(shop, { ...readState(shop), nextCode: 2 });
      const t = newTask('shop', 'promo');
      assert.strictEqual(readState(t).code, 'TASK-0005');
      assert.strictEqual(readState(shop).nextCode, 6);
    });
    it('a hidden directory with a task state of the epic is not counted: the dry run and the real run agree', () => {
      const hidden = path.join(shop, '.stash');
      fs.mkdirSync(path.join(hidden, '.claude'), { recursive: true });
      writeState(hidden, { ...readState(path.join(shop, 'cart')), slug: 'stash', code: 'TASK-0099' });
      try {
        const d = json(['new', 'tmp', '--epic', 'shop', '--no-code', '--no-launch', '--dry-run']);
        const r = json(['new', 'tmp', '--epic', 'shop', '--no-code', '--no-launch']);
        assert.strictEqual(r.code, 0, r.all);
        assert.strictEqual(r.doc.result.code, d.doc.result.code);
        assert.notStrictEqual(r.doc.result.code, 'TASK-0100');
        fs.rmSync(path.join(shop, 'tmp'), { recursive: true, force: true });
        writeState(shop, { ...readState(shop), nextCode: W.codeNumber(r.doc.result.code) });
      } finally {
        fs.rmSync(hidden, { recursive: true, force: true });
      }
    });
    it('a dry run says the code and writes nothing', () => {
      const before = fs.readFileSync(stateFile(shop), 'utf8');
      const d = json(['new', 'gift', '--epic', 'shop', '--no-code', '--no-launch', '--dry-run']);
      assert.strictEqual(d.code, 0, d.all);
      assert.strictEqual(d.doc.result.code, 'TASK-0006');
      const plain = wsg(['new', 'gift', '--epic', 'shop', '--no-code', '--no-launch', '--dry-run']);
      assert.strictEqual(JSON.parse(plain.out).state.code, 'TASK-0006');
      assert.strictEqual(fs.readFileSync(stateFile(shop), 'utf8'), before);
      assert.ok(!fs.existsSync(path.join(shop, 'gift')));
    });
    it('a failed creation puts the counter back', () => {
      const before = fs.readFileSync(stateFile(shop), 'utf8');
      const tasksMd = path.join(shop, 'tasks.md');
      fs.chmodSync(tasksMd, 0o444);
      try {
        const f = json(['new', 'broken', '--epic', 'shop', '--no-code', '--no-launch']);
        assert.notStrictEqual(f.code, 0, f.all);
        assert.strictEqual(f.doc.error.code, 'step_failed', f.all);
      } finally {
        fs.chmodSync(tasksMd, 0o644);
      }
      assert.strictEqual(fs.readFileSync(stateFile(shop), 'utf8'), before);
      assert.ok(!fs.existsSync(path.join(shop, 'broken')));
    });
  }

  console.log('shown');
  {
    it('tasks.md: the code after the slug, before the ticket and the title', () => {
      newTask('shop', 'ads', ['--ticket', 'ACME-9', '--title', 'Ads banner']);
      assert.match(tasksBlock(shop), /- `ads\/` TASK-0006 ACME-9 — Ads banner\n/);
      assert.match(tasksBlock(shop), /- `cart\/` TASK-0001\n/);
    });
    it('wsg list --json: code on every entry; null for an epic and a task outside one', () => {
      assert.strictEqual(listEntry('shop', 'ads').code, 'TASK-0006');
      assert.strictEqual(listEntry('shop').code, null);
      assert.strictEqual(listEntry('solo').code, null);
      const keys = Object.keys(listEntry('shop', 'ads'));
      assert.strictEqual(keys[keys.indexOf('ticket') + 1], 'code');
    });
    it('wsg list: the code after the slug and markers, before the ticket', () => {
      assert.match(wsg(['list']).out, /^ {2}ads TASK-0006 ACME-9 — Ads banner$/m);
    });
    it('wsg next --json: the code in each task', () => {
      const n = json(['next', 'shop']);
      assert.strictEqual(n.code, 0, n.all);
      assert.strictEqual(n.doc.result.ready.find((x) => x.slug === 'ads').code, 'TASK-0006');
    });
    it('wsg check in the epic: the code in the task line, no warning', () => {
      const c = wsg(['check', 'shop']);
      assert.match(c.out, /task ads TASK-0006 ACME-9/);
      assert.doesNotMatch(c.out, /code TASK-/);
    });
  }

  console.log('kept');
  {
    const ads = path.join(shop, 'ads');
    const ok = (args) => { const r = wsg(args); assert.strictEqual(r.code, 0, r.all); };
    it('wsg title keeps it', () => { ok(['title', 'shop/ads', 'New ads']); assert.strictEqual(readState(ads).code, 'TASK-0006'); });
    it('wsg wave keeps it', () => { ok(['wave', 'shop/ads', '2']); assert.strictEqual(readState(ads).code, 'TASK-0006'); });
    it('wsg status keeps it', () => { ok(['status', 'shop/ads', 'done']); assert.strictEqual(readState(ads).code, 'TASK-0006'); });
    it('wsg archive and unarchive keep it', () => {
      ok(['archive', 'shop/ads']);
      assert.strictEqual(readState(ads).code, 'TASK-0006');
      assert.strictEqual(listEntry('shop', 'ads').code, 'TASK-0006');
      ok(['unarchive', 'shop/ads']);
      assert.strictEqual(readState(ads).code, 'TASK-0006');
    });
  }

  console.log('wsg codes');
  const mall = newEpic('mall');
  {
    // Four tasks made before codes: two of one day (the slug decides when born at once is not told
    // apart), one earlier, one later; one done, one archived.
    const b = newTask('mall', 'bravo');
    const a = newTask('mall', 'alpha');
    const z = newTask('mall', 'zulu');
    const d = newTask('mall', 'delta');
    assert.strictEqual(wsg(['status', 'mall/zulu', 'done']).code, 0);
    assert.strictEqual(wsg(['status', 'mall/delta', 'done']).code, 0);
    assert.strictEqual(wsg(['archive', 'mall/delta']).code, 0);
    uncode(b, '2026-02-01');
    uncode(a, '2026-02-01');
    uncode(z, '2026-01-15');
    uncode(d, '2026-03-01');
    resetCounter(mall);
    // Same day, same birth time as far as the order goes: created decides, then birth, then slug.
    const sameBirth = fs.statSync(a).birthtimeMs === fs.statSync(b).birthtimeMs;
    const dry = json(['codes', 'mall', '--dry-run']);
    it('--dry-run: the plan, in the order made; nothing written, no lock', () => {
      assert.strictEqual(dry.code, 0, dry.all);
      const r = dry.doc.result;
      assert.strictEqual(r.workspace, mall);
      assert.strictEqual(r.epic, 'mall');
      assert.strictEqual(r.changed, true);
      assert.strictEqual(r.nextCode, 5);
      assert.strictEqual(r.tasksMdUpdated, true);
      const order = r.assigned.map((x) => x.task);
      assert.strictEqual(order[0], 'zulu');
      assert.strictEqual(order[3], 'delta');
      // bravo was made first: its directory is older, unless the file system can't tell.
      assert.deepStrictEqual(order.slice(1, 3), sameBirth ? ['alpha', 'bravo'] : ['bravo', 'alpha']);
      assert.deepStrictEqual(r.assigned.map((x) => x.code), ['TASK-0001', 'TASK-0002', 'TASK-0003', 'TASK-0004']);
      assert.strictEqual(r.assigned[0].path, z);
      for (const ws of [a, b, z, d]) assert.strictEqual(readState(ws).code, undefined);
      assert.strictEqual(readState(mall).nextCode, undefined);
      assert.ok(noLock(mall));
    });
    it('a busy task refuses the whole run: busy, nothing written', () => {
      const free = hold(a);
      try {
        const r = json(['codes', 'mall']);
        assert.strictEqual(r.code, 2, r.all);
        assert.strictEqual(r.doc.error.code, 'busy');
      } finally {
        free();
      }
      for (const ws of [a, b, z, d]) assert.strictEqual(readState(ws).code, undefined);
      assert.strictEqual(readState(mall).nextCode, undefined);
      assert.ok(noLock(mall) && noLock(b) && noLock(z));
    });
    const real = json(['codes', 'mall']);
    it('gives the codes as planned: done and archived tasks too', () => {
      assert.strictEqual(real.code, 0, real.all);
      assert.deepStrictEqual(real.doc.result, dry.doc.result);
      for (const x of real.doc.result.assigned) assert.strictEqual(readState(x.path).code, x.code);
      assert.strictEqual(readState(mall).nextCode, 5);
      assert.ok(noLock(mall) && noLock(a) && noLock(d));
    });
    it('an archived task: only the code added, its archive record and version kept', () => {
      const s = readState(d);
      assert.strictEqual(s.code, 'TASK-0004');
      assert.strictEqual(s.status, 'archived');
      assert.strictEqual(s.version, W.ARCHIVED_STATE_VERSION);
      assert.ok(s.archive);
    });
    it('tasks.md lists them', () => assert.match(tasksBlock(mall), /- `zulu\/` TASK-0001/));
    it('run again: nothing to give, changed false, nothing written', () => {
      const before = fs.readFileSync(stateFile(mall), 'utf8');
      const again = json(['codes', 'mall']);
      assert.strictEqual(again.code, 0, again.all);
      assert.deepStrictEqual(again.doc.result.assigned, []);
      assert.strictEqual(again.doc.result.changed, false);
      assert.strictEqual(fs.readFileSync(stateFile(mall), 'utf8'), before);
      const plain = wsg(['codes', 'mall']);
      assert.strictEqual(plain.code, 0, plain.all);
      assert.match(plain.out, /every task has a code, nothing to give/);
    });
    it('a code given is never changed, nor a number given again: an old task gets a new number', () => {
      const e = newTask('mall', 'echo');
      assert.strictEqual(readState(e).code, 'TASK-0005');
      uncode(e, '2025-01-01');
      const r = json(['codes', 'mall']);
      assert.deepStrictEqual(r.doc.result.assigned.map((x) => [x.task, x.code]), [['echo', 'TASK-0006']]);
      assert.strictEqual(readState(z).code, 'TASK-0001');
    });
    it('tasks.md without the codes (an older wsg rendered it): changed, put back, said', () => {
      const md = path.join(mall, 'tasks.md');
      const full = fs.readFileSync(md, 'utf8');
      fs.writeFileSync(md, full.replace(/ TASK-\d{4}/g, ''));
      const d = json(['codes', 'mall', '--dry-run']);
      assert.deepStrictEqual([d.doc.result.changed, d.doc.result.tasksMdUpdated, d.doc.result.assigned], [true, true, []]);
      const r = json(['codes', 'mall']);
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual([r.doc.result.changed, r.doc.result.tasksMdUpdated], [true, true]);
      assert.strictEqual(fs.readFileSync(md, 'utf8'), full);
      const again = json(['codes', 'mall']);
      assert.deepStrictEqual([again.doc.result.changed, again.doc.result.tasksMdUpdated], [false, false]);
    });
    it('from inside a task of the epic, and inside the epic: the epic', () => {
      assert.strictEqual(json(['codes', '--dry-run'], { cwd: a }).doc.result.epic, 'mall');
      assert.strictEqual(json(['codes', '--dry-run'], { cwd: mall }).doc.result.epic, 'mall');
      assert.strictEqual(json(['codes', '--dry-run', '--ws', 'mall']).doc.result.epic, 'mall');
    });
    it('refused, the same with --dry-run: a task outside an epic, a task named, an epic and --ws, an archived epic', () => {
      for (const dryRun of [[], ['--dry-run']]) {
        const solo = json(['codes', 'solo', ...dryRun]);
        assert.strictEqual(solo.code, 2, solo.all);
        assert.match(solo.doc.error.message, /task without an epic/);
        const named = json(['codes', 'mall/alpha', ...dryRun]);
        assert.strictEqual(named.code, 2, named.all);
        assert.match(named.doc.error.message, /name its epic, wsg codes mall/);
        assert.strictEqual(json(['codes', 'mall', '--ws', 'mall', ...dryRun]).code, 2);
      }
      const old = newEpic('old');
      assert.strictEqual(wsg(['archive', 'old']).code, 0, 'archive old');
      const r = json(['codes', 'old']);
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.doc.error.message, /archived/);
      assert.ok(old);
    });
    it('a failed write puts every state and the counter back: step_failed', () => {
      const g = newTask('mall', 'golf');
      uncode(g);
      const epicBefore = fs.readFileSync(stateFile(mall), 'utf8');
      const tasksMd = path.join(mall, 'tasks.md');
      fs.chmodSync(tasksMd, 0o444);
      let r;
      try {
        r = json(['codes', 'mall']);
      } finally {
        fs.chmodSync(tasksMd, 0o644);
      }
      assert.strictEqual(r.code, 1, r.all);
      assert.strictEqual(r.doc.error.code, 'step_failed');
      assert.strictEqual(r.doc.error.rollback, 'done');
      assert.strictEqual(readState(g).code, undefined);
      assert.strictEqual(fs.readFileSync(stateFile(mall), 'utf8'), epicBefore);
      assert.ok(noLock(mall) && noLock(g));
      assert.strictEqual(json(['codes', 'mall']).doc.result.assigned[0].task, 'golf');
    });
    it('the plain run lists the codes; --dry-run without --json prints the plan as JSON', () => {
      const f = newTask('mall', 'fox');
      uncode(f);
      const p = JSON.parse(wsg(['codes', 'mall', '--dry-run']).out);
      assert.deepStrictEqual(p.assigned.map((x) => x.code), ['TASK-0010']);
      const r = wsg(['codes', 'mall']);
      assert.strictEqual(r.code, 0, r.all);
      assert.match(r.out, /codes given to 1 task/);
      assert.match(r.out, /TASK-0010 {2}fox/);
    });
  }

  console.log('wsg new in an epic with tasks made before codes');
  const mart = newEpic('mart');
  {
    const one = newTask('mart', 'one');
    const two = newTask('mart', 'two');
    uncode(one, '2026-01-01');
    uncode(two, '2026-01-02');
    resetCounter(mart);
    const d = json(['new', 'three', '--epic', 'mart', '--no-code', '--no-launch', '--dry-run']);
    it('--dry-run says the code the real run gives, after the old ones', () => {
      assert.strictEqual(d.doc.result.code, 'TASK-0003');
      assert.strictEqual(readState(one).code, undefined);
    });
    const r = json(['new', 'three', '--epic', 'mart', '--no-code', '--no-launch']);
    it('the old tasks get the lower numbers first, the new one the next', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(readState(one).code, 'TASK-0001');
      assert.strictEqual(readState(two).code, 'TASK-0002');
      assert.strictEqual(r.doc.result.code, 'TASK-0003');
      assert.strictEqual(readState(path.join(mart, 'three')).code, 'TASK-0003');
      assert.strictEqual(readState(mart).nextCode, 4);
    });
    it('a busy old task is skipped with a warning; it keeps no number', () => {
      const four = newTask('mart', 'four');
      const five = newTask('mart', 'five');
      uncode(four, '2026-01-03');
      uncode(five, '2026-01-04');
      const free = hold(four);
      let s;
      try {
        s = json(['new', 'six', '--epic', 'mart', '--no-code', '--no-launch']);
      } finally {
        free();
      }
      assert.strictEqual(s.code, 0, s.all);
      assert.ok(s.doc.warnings.some((w) => /four: another command holds it/.test(w)), s.all);
      assert.strictEqual(readState(four).code, undefined);
      assert.strictEqual(readState(five).code, 'TASK-0006');
      assert.strictEqual(s.doc.result.code, 'TASK-0007');
      assert.strictEqual(json(['codes', 'mart']).doc.result.assigned[0].code, 'TASK-0008');
    });
  }

  console.log('the state');
  {
    const cart = path.join(shop, 'cart');
    const saved = fs.readFileSync(stateFile(cart), 'utf8');
    const savedEpic = fs.readFileSync(stateFile(shop), 'utf8');
    const unreadable = (ws, state, re) => {
      writeState(ws, state);
      const r = json(['list']);
      const e = ws === shop ? r.doc.result.workspaces.find((w) => w.slug === 'shop') : null;
      const problems = e ? e.problems : r.doc.result.workspaces.flatMap((w) => w.tasks).flatMap((x) => x.problems);
      assert.ok(problems.some((p) => re.test(p)), JSON.stringify(problems));
    };
    it('"code": "TASK-1" does not read, with the reason', () => {
      unreadable(cart, { ...JSON.parse(saved), code: 'TASK-1' }, /"code" must be TASK-NNNN/);
    });
    it('"nextCode": 0 does not read', () => {
      fs.writeFileSync(stateFile(cart), saved);
      unreadable(shop, { ...JSON.parse(savedEpic), nextCode: 0 }, /"nextCode" belongs only to an epic, as an integer from 1/);
    });
    it('"nextCode" in a task does not read', () => {
      fs.writeFileSync(stateFile(shop), savedEpic);
      unreadable(cart, { ...JSON.parse(saved), nextCode: 3 }, /"nextCode" belongs only to an epic/);
      fs.writeFileSync(stateFile(cart), saved);
    });
    it('a code in a task without an epic (an older wsg\'s move --out): reads, list null, check warns, the next write drops it', () => {
      const solo = path.join(wsRoot, 'solo');
      writeState(solo, { ...readState(solo), code: 'TASK-0009' });
      assert.strictEqual(listEntry('solo').code, null);
      assert.match(wsg(['check', 'solo']).out, /"code" "TASK-0009" in a task without an epic: ignored/);
      assert.strictEqual(wsg(['status', 'solo', 'review']).code, 0);
      assert.strictEqual(readState(solo).code, undefined);
    });
    it('a code in an epic\'s state (an older wsg\'s move --out, then promote): reads, check warns', () => {
      const epicText = fs.readFileSync(stateFile(shop), 'utf8');
      writeState(shop, { ...JSON.parse(epicText), code: 'TASK-0003' });
      assert.deepStrictEqual(listEntry('shop').problems, []);
      assert.strictEqual(listEntry('shop').code, null);
      assert.match(wsg(['check', 'shop']).out, /"code" "TASK-0003" in an epic: ignored/);
      fs.writeFileSync(stateFile(shop), epicText);
    });
    it('wsg check in the epic: a code two tasks have, a code the counter has not passed', () => {
      const pay = path.join(shop, 'pay');
      const payState = fs.readFileSync(stateFile(pay), 'utf8');
      writeState(pay, { ...readState(pay), code: 'TASK-0001' });
      writeState(shop, { ...readState(shop), nextCode: 3 });
      const c = wsg(['check', 'shop']);
      assert.match(c.out, /code TASK-0001 is given to more than one task: cart, pay/);
      assert.match(c.out, /code TASK-0004 of refund is not below the epic's "nextCode" 3/);
      const plan = json(['codes', 'shop', '--dry-run']).doc;
      assert.ok(plan.warnings.some((w) => /code TASK-0001 is given to more than one task/.test(w)), JSON.stringify(plan.warnings));
      fs.writeFileSync(stateFile(pay), payState);
      fs.writeFileSync(stateFile(shop), savedEpic);
    });
  }

  console.log('wsg move');
  {
    const cart = path.join(shop, 'cart');
    const out = json(['move', 'shop/cart', '--out']);
    const moved = path.join(wsRoot, 'cart');
    it('--out drops the code, and says so', () => {
      assert.strictEqual(out.code, 0, out.all);
      assert.strictEqual(out.doc.result.codeDropped, true);
      assert.strictEqual(out.doc.result.previousCode, 'TASK-0001');
      assert.strictEqual(out.doc.result.code, null);
      assert.strictEqual(readState(moved).code, undefined);
      assert.ok(!fs.existsSync(cart));
    });
    it('into an epic: the next code of that epic, its counter moved', () => {
      const before = readState(mall).nextCode;
      const into = json(['move', 'cart', '--epic', 'mall']);
      assert.strictEqual(into.code, 0, into.all);
      assert.strictEqual(into.doc.result.code, W.codeOf(before));
      assert.strictEqual(into.doc.result.previousCode, null);
      assert.strictEqual(readState(path.join(mall, 'cart')).code, W.codeOf(before));
      assert.strictEqual(readState(mall).nextCode, before + 1);
      assert.match(tasksBlock(mall), new RegExp(`- \`cart/\` ${W.codeOf(before)}`));
    });
    it('into another epic: the old code goes, the new epic\'s next one comes; a dry run says it first', () => {
      const old = readState(path.join(mall, 'cart')).code;
      uncode(path.join(mart, 'four'));
      const next = readState(mart).nextCode;
      const d = json(['move', 'mall/cart', '--epic', 'mart', '--dry-run']);
      assert.strictEqual(d.doc.result.code, W.codeOf(next + 1), 'mart still has four without a code');
      const r = json(['move', 'mall/cart', '--epic', 'mart']);
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.previousCode, old);
      assert.strictEqual(r.doc.result.code, W.codeOf(next + 1));
      assert.strictEqual(readState(path.join(mart, 'four')).code, W.codeOf(next), 'the task without a code got its code first');
      assert.strictEqual(readState(path.join(mart, 'cart')).code, W.codeOf(next + 1));
      assert.strictEqual(readState(mart).nextCode, next + 2);
    });
    it('into a new epic: TASK-0001, the counter 2', () => {
      const r = json(['move', 'mart/cart', '--epic', 'outlet', '--new-epic']);
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.code, 'TASK-0001');
      assert.strictEqual(readState(path.join(wsRoot, 'outlet', 'cart')).code, 'TASK-0001');
      assert.strictEqual(readState(path.join(wsRoot, 'outlet')).nextCode, 2);
    });
    it('into an epic with a busy task without a code: skipped, no number kept for it', () => {
      const epic = newEpic('depot');
      const busy = newTask('depot', 'busy');
      const free2 = newTask('depot', 'free');
      uncode(busy, '2026-01-01');
      uncode(free2, '2026-01-02');
      resetCounter(epic);
      newTask('shop', 'crate');
      const release = hold(busy);
      let r;
      try {
        r = json(['move', 'shop/crate', '--epic', 'depot']);
      } finally {
        release();
      }
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(readState(busy).code, undefined);
      assert.strictEqual(readState(free2).code, 'TASK-0001');
      assert.strictEqual(r.doc.result.code, 'TASK-0002');
      assert.strictEqual(readState(path.join(epic, 'crate')).code, 'TASK-0002');
      assert.strictEqual(readState(epic).nextCode, 3);
    });
    it('into the epic it is in: changed false, its code kept in the result', () => {
      const ws = path.join(wsRoot, 'depot', 'crate');
      const r = json(['move', 'depot/crate', '--epic', 'depot']);
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(r.doc.result.changed, false);
      assert.strictEqual(r.doc.result.code, readState(ws).code);
      assert.strictEqual(r.doc.result.previousCode, readState(ws).code);
    });
    it('the plain move says the code', () => {
      const r = wsg(['move', 'outlet/cart', '--out']);
      assert.strictEqual(r.code, 0, r.all);
      assert.match(r.out, /its code TASK-0001 went with the epic/);
    });
  }

  console.log('wsg promote');
  {
    it('a task outside an epic has no code to drop: promote leaves no code in the epic it makes', () => {
      const r = json(['promote', 'cart']);
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(readState(path.join(wsRoot, 'cart')).code, undefined);
    });
  }

  console.log('wsg promote of a task an older wsg left a code in');
  {
    it('the code is said dropped, and the epic it makes has none', () => {
      const t = newTask('shop', 'bin');
      const out = json(['move', 'shop/bin', '--out']);
      assert.strictEqual(out.code, 0, out.all);
      const ws = path.join(wsRoot, 'bin');
      writeState(ws, { ...readState(ws), code: 'TASK-0042' });
      const r = json(['promote', 'bin']);
      assert.strictEqual(r.code, 0, r.all);
      assert.ok(r.doc.result.dropped.includes('code'), JSON.stringify(r.doc.result.dropped));
      assert.strictEqual(readState(ws).code, undefined);
      assert.ok(t);
    });
  }

  console.log('help');
  {
    it('wsg codes --help in English and Russian; the general help lists it', () => {
      assert.match(wsg(['codes', '--help']).out, /^wsg codes \[<epic>\]/m);
      assert.match(wsg(['codes', '--help'], { env: { WSG_LANG: 'ru' } }).out, /^wsg codes \[<эпик>\]/m);
      assert.match(wsg(['--help']).out, /wsg codes \[<epic>\]/);
      assert.match(wsg(['--help'], { env: { WSG_LANG: 'ru' } }).out, /wsg codes \[<эпик>\]/);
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
