'use strict';

// The queue of an epic's tasks: a task's wave and its blocked record in its state (lib/workspace.js),
// the readiness rule (lib/queue.js), wsg wave, wsg block, wsg unblock, wsg next and the queue fields
// of wsg list. Every command runs in a child process with its own HOME, WS_ROOT and config. Nothing
// here needs the network or a real agent.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const W = require(path.join(ROOT, 'lib', 'workspace.js'));
const Q = require(path.join(ROOT, 'lib', 'queue.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-queue-')));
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
const raw = (ws) => fs.readFileSync(stateFile(ws), 'utf8');
const exists = (p) => fs.existsSync(p);
const noLock = (ws) => !exists(path.join(ws, '.claude', 'wsg.lock'));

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

(async () => {
  console.log('the state: wave and blocked');
  {
    const task = { version: 2, kind: 'task', slug: 'pay', title: 'Pay', epic: { slug: 'shop' }, status: 'open', sources: [] };
    const ok = (extra) => W.stateProblem({ ...task, ...extra });
    const bad = (extra, re) => assert.match(ok(extra), re);
    it('a wave 1..9999 on a task of an epic reads', () => {
      assert.strictEqual(ok({ wave: 1 }), '');
      assert.strictEqual(ok({ wave: 9999 }), '');
    });
    it('a wave that is no whole number 1..9999 is refused', () => {
      for (const wave of [0, -1, 1.5, '8', 10000, null, true]) bad({ wave }, /"wave" belongs only to a task of an epic/);
    });
    it('a wave on a task without an epic, or on an epic, is refused', () => {
      const { epic: _e, ...alone } = task;
      assert.match(W.stateProblem({ ...alone, wave: 2 }), /"wave"/);
      assert.match(W.stateProblem({ version: 3, kind: 'epic', slug: 'shop', sources: [], wave: 2 }), /"wave"/);
    });
    it('a blocked record with a reason, waits or both reads', () => {
      assert.strictEqual(ok({ blocked: { date: '2026-12-08', reason: 'storage format first' } }), '');
      assert.strictEqual(ok({ blocked: { date: '2026-12-08', waits: ['cart'] } }), '');
      assert.strictEqual(ok({ blocked: { date: '2026-12-08', reason: 'r', waits: ['cart', 'auth'] } }), '');
    });
    const record = (b) => bad({ blocked: b }, /"blocked" belongs only to a task of an epic/);
    it('a record without a reason and waits is refused', () => record({ date: '2026-12-08' }));
    it('a record with a bad date is refused', () => {
      record({ date: '2026-02-30', reason: 'r' });
      record({ date: '08.12.2026', reason: 'r' });
      record({ reason: 'r' });
    });
    it('a record that waits for its own task is refused', () => record({ date: '2026-12-08', waits: ['pay'] }));
    it('a record that names a task twice is refused', () => record({ date: '2026-12-08', waits: ['cart', 'cart'] }));
    it('a record with a wait that is no slug is refused', () => {
      record({ date: '2026-12-08', waits: ['Cart'] });
      record({ date: '2026-12-08', waits: ['../x'] });
      record({ date: '2026-12-08', waits: [] });
      record({ date: '2026-12-08', waits: 'cart' });
    });
    it('a reason that is no one line, too long, untrimmed or with a comment marker is refused', () => {
      for (const reason of ['two\nlines', 'x'.repeat(201), ' padded', '', 'a <!-- b', 'a --> b', 'tab\there']) record({ date: '2026-12-08', reason });
      assert.strictEqual(ok({ blocked: { date: '2026-12-08', reason: 'я'.repeat(200) } }), '');
    });
    it('a record with another key is refused', () => record({ date: '2026-12-08', reason: 'r', by: 'me' }));
    it('a record on a task without an epic is refused', () => {
      const { epic: _e, ...alone } = task;
      assert.match(W.stateProblem({ ...alone, blocked: { date: '2026-12-08', reason: 'r' } }), /"blocked"/);
    });
    it('reasonProblem: a given reason, trimmed', () => {
      assert.strictEqual(W.reasonProblem('  fine  '), '');
      assert.match(W.reasonProblem('a\nb'), /--reason must be one line/);
      assert.match(W.reasonProblem('   '), /--reason/);
    });
    it('reasons reject Unicode line separators and C1 controls, including at the edges', () => {
      for (const control of ['\u2028', '\u2029', '\u0085', '\u009f']) {
        record({ date: '2026-12-08', reason: `a${control}b` });
        assert.match(W.reasonProblem(`${control}a`), /--reason/);
      }
    });
  }

  console.log('the readiness rule');
  {
    const task = (slug, o = {}) => ({ slug, status: 'open', archived: false, finished: false, wave: null, blocked: null, started: false, ...o });
    const run = (tasks) => Object.fromEntries([...Q.queueOf(tasks)].map(([s, v]) => [s, v.queue]));
    const wait = (slug, tasks) => Q.queueOf(tasks).get(slug).waitingFor;
    it('a record without waits is a manual block', () => {
      assert.deepStrictEqual(run([task('a', { blocked: { date: '2026-12-08', reason: 'r' } }), task('b')]), { a: 'blocked', b: 'next' });
    });
    it('an unmet wait waits, a met one no longer blocks', () => {
      const b = { date: '2026-12-08', reason: 'r', waits: ['a'] };
      assert.deepStrictEqual(run([task('a'), task('b', { blocked: b })]), { a: 'next', b: 'waiting' });
      assert.deepStrictEqual(wait('b', [task('a'), task('b', { blocked: b })]), ['a']);
      assert.deepStrictEqual(run([task('a', { status: 'done', finished: true }), task('b', { blocked: b })]), { a: null, b: 'next' });
    });
    it('a task archived when it was done counts as done', () => {
      const tasks = [task('a', { status: 'archived', archived: true, finished: true }), task('b', { blocked: { date: '2026-12-08', waits: ['a'] } })];
      assert.deepStrictEqual(run(tasks), { a: null, b: 'next' });
    });
    it('a task archived before it was done does not', () => {
      const tasks = [task('a', { status: 'archived', archived: true }), task('b', { blocked: { date: '2026-12-08', waits: ['a'] } })];
      assert.deepStrictEqual(run(tasks), { a: null, b: 'waiting' });
    });
    it('a wait for no task of the epic still waits', () => {
      const tasks = [task('b', { blocked: { date: '2026-12-08', waits: ['gone'] } })];
      assert.deepStrictEqual(run(tasks), { b: 'waiting' });
      assert.deepStrictEqual(wait('b', tasks), ['gone']);
    });
    it('a started task is never next', () => {
      assert.deepStrictEqual(run([task('a', { started: true, wave: 1 }), task('b', { wave: 2 })]), { a: 'started', b: 'next' });
    });
    it('next: the ready ones of the lowest wave that has one', () => {
      const tasks = [task('a', { wave: 3 }), task('b', { wave: 2 }), task('c', { wave: 2 }), task('d', { wave: 1, blocked: { date: '2026-12-08', reason: 'r' } })];
      assert.deepStrictEqual(run(tasks), { a: 'ready', b: 'next', c: 'next', d: 'blocked' });
    });
    it('a task without a wave comes after every wave', () => {
      assert.deepStrictEqual(run([task('a'), task('b', { wave: 9 })]), { a: 'ready', b: 'next' });
      assert.deepStrictEqual(run([task('a'), task('b')]), { a: 'next', b: 'next' });
    });
    it('review, done, archived and unreadable tasks are out of the queue', () => {
      const tasks = [task('a', { status: 'review', wave: 1 }), task('b', { status: 'done', finished: true }), task('c', { archived: true }), task('d', { status: null }), task('e', { wave: 5 })];
      assert.deepStrictEqual(run(tasks), { a: null, b: null, c: null, d: null, e: 'next' });
      assert.deepStrictEqual(wait('a', [task('a', { status: 'review', blocked: { date: '2026-12-08', waits: ['x'] } })]), []);
    });
    it('ties keep the order given', () => {
      const r = Q.queueOf([task('z', { wave: 1 }), task('a', { wave: 1 })]);
      assert.deepStrictEqual([...r.keys()], ['z', 'a']);
    });
    it('nothing ready: no next', () => assert.deepStrictEqual(run([task('a', { blocked: { date: '2026-12-08', reason: 'r' } })]), { a: 'blocked' }));
    it('finished(): done, or archived when it was done', () => {
      assert.strictEqual(Q.finished({ kind: 'task', status: 'done' }), true);
      assert.strictEqual(Q.finished({ kind: 'task', status: 'open' }), false);
      assert.strictEqual(Q.finished({ kind: 'task', status: 'archived', archive: { previous: { status: 'done', closed: '2026-12-01' } } }), true);
      assert.strictEqual(Q.finished({ kind: 'task', status: 'archived', archive: { previous: { status: 'review', closed: null } } }), false);
    });
    it('cycleIn: a circle from the task back to it, or null', () => {
      const tasks = [{ slug: 'a', blocked: null }, { slug: 'b', blocked: { waits: ['c'] } }, { slug: 'c', blocked: { waits: ['a'] } }];
      assert.deepStrictEqual(Q.cycleIn(tasks, 'a', ['b']), ['a', 'b', 'c', 'a']);
      assert.strictEqual(Q.cycleIn(tasks, 'a', ['x']), null);
      assert.deepStrictEqual(Q.cycleIn(tasks, 'c', ['b']), ['c', 'b', 'c']);
      assert.strictEqual(Q.cycleIn(tasks, 'b', ['a']), null);
      assert.deepStrictEqual(Q.cycleIn(tasks, 'a', ['a']), ['a', 'a']);
    });
  }

  console.log('wsg wave');
  {
    const ep = epicWith('shop', ['auth', 'cart', 'pay']);
    const pay = path.join(ep, 'pay');
    const tasksMd = () => fs.readFileSync(path.join(ep, 'tasks.md'), 'utf8');
    const md = tasksMd();
    const read0 = wsg(['wave', 'shop/pay']);
    it('without a value: prints none', () => {
      assert.strictEqual(read0.code, 0, read0.all);
      assert.strictEqual(read0.out, 'none\n');
    });
    const dry = json(['wave', 'shop/pay', '8', '--dry-run']);
    it('--dry-run --json: the plan, nothing written, no lock', () => {
      assert.strictEqual(dry.code, 0, dry.all);
      assert.strictEqual(dry.doc.dryRun, true);
      assert.deepStrictEqual(dry.doc.result, {
        workspace: pay, task: 'pay', epic: 'shop', wave: 8, previous: null, changed: true,
        title: 'pay', previousTitle: 'pay', files: [], tasksMdUpdated: false,
      });
      assert.strictEqual(readState(pay).wave, undefined);
      assert.ok(noLock(pay) && noLock(ep));
    });
    const plainDry = wsg(['wave', 'shop/pay', '8', '--dry-run']);
    it('--dry-run: the plan as JSON with errors and warnings', () => {
      assert.strictEqual(plainDry.code, 0, plainDry.all);
      const doc = JSON.parse(plainDry.out);
      assert.strictEqual(doc.wave, 8);
      assert.deepStrictEqual(doc.errors, []);
    });
    const set = wsg(['wave', 'shop/pay', '8']);
    it('sets it: the state, no lock left, tasks.md as it was', () => {
      assert.strictEqual(set.code, 0, set.all);
      assert.match(set.out, /pay: wave none -> 8/);
      assert.strictEqual(readState(pay).wave, 8);
      assert.ok(noLock(pay) && noLock(ep));
      assert.strictEqual(tasksMd(), md);
    });
    it('takes no --ws: invalid input', () => assert.strictEqual(wsg(['wave', 'shop/pay', '--ws', 'shop']).code, 2));
    const back = json(['wave', 'shop/pay']);
    it('--json reads it', () => {
      assert.strictEqual(back.code, 0, back.all);
      assert.strictEqual(back.doc.result.wave, 8);
      assert.strictEqual(back.doc.result.changed, false);
    });
    const before = raw(pay);
    const same = json(['wave', 'shop/pay', '8']);
    it('the wave it has: changed false, nothing written', () => {
      assert.strictEqual(same.code, 0, same.all);
      assert.strictEqual(same.doc.result.changed, false);
      assert.strictEqual(raw(pay), before);
    });
    it('named by a path and from inside the task', () => {
      assert.strictEqual(wsg(['wave', pay]).out, '8\n');
      assert.strictEqual(wsg(['wave', '.'], { cwd: pay }).out, '8\n');
    });
    const cleared = json(['wave', 'shop/pay', 'none']);
    it('none clears it: the key goes', () => {
      assert.strictEqual(cleared.code, 0, cleared.all);
      assert.deepStrictEqual([cleared.doc.result.wave, cleared.doc.result.previous, cleared.doc.result.changed], [null, 8, true]);
      assert.ok(!('wave' in readState(pay)));
    });
    // Unknown keys of the state are kept.
    writeState(pay, { ...readState(pay), later: { x: 1 } });
    wsg(['wave', 'shop/pay', '2']);
    it('keys this wsg does not know are kept', () => assert.deepStrictEqual(readState(pay).later, { x: 1 }));
    for (const v of ['0', '10000', '1.5', 'x', '08']) {
      const r = json(['wave', 'shop/pay', v]);
      const d = json(['wave', 'shop/pay', v, '--dry-run']);
      it(`wave ${v}: invalid input, rollback none, the same document with --dry-run`, () => {
        assert.strictEqual(r.code, 2, r.all);
        assert.strictEqual(r.doc.error.code, 'invalid_input');
        assert.strictEqual(r.doc.error.rollback, 'none');
        assert.match(r.doc.error.message, /is no wave/);
        assert.deepStrictEqual(d.doc.result, r.doc.result);
        assert.deepStrictEqual(d.doc.error, r.doc.error);
        assert.strictEqual(readState(pay).wave, 2);
      });
    }
    const epicR = json(['wave', 'shop', '3']);
    it('an epic: invalid input', () => {
      assert.strictEqual(epicR.code, 2, epicR.all);
      assert.match(epicR.doc.error.message, /is an epic/);
    });
    assert.strictEqual(wsg(['new', 'solo', '--no-code', '--no-launch']).code, 0);
    const solo = json(['wave', 'solo', '3']);
    const soloRead = wsg(['wave', 'solo']);
    it('a task outside an epic: invalid input, reading too, no lock', () => {
      assert.strictEqual(solo.code, 2, solo.all);
      assert.match(solo.doc.error.message, /not a task of an epic/);
      assert.strictEqual(soloRead.code, 2, soloRead.all);
      assert.ok(noLock(path.join(wsRoot, 'solo')));
    });
    it('no task named: invalid input', () => assert.strictEqual(wsg(['wave']).code, 2));
    it('three words: invalid input', () => assert.strictEqual(wsg(['wave', 'shop/pay', '1', '2']).code, 2));

    // A lock held by a live process: busy, nothing written. The task's, then the epic's.
    const held = JSON.stringify({ pid: process.pid, time: new Date().toISOString() });
    for (const [what, dir] of [['the task', pay], ['the epic', ep]]) {
      const lockFile = path.join(dir, '.claude', 'wsg.lock');
      fs.writeFileSync(lockFile, held);
      const busy = json(['wave', 'shop/pay', '5']);
      const r = json(['wave', 'shop/pay']);
      const d = json(['wave', 'shop/pay', '5', '--dry-run']);
      fs.unlinkSync(lockFile);
      it(`${what}'s lock held: busy, exit 2, nothing written; a read and a dry run take none`, () => {
        assert.strictEqual(busy.code, 2, busy.all);
        assert.strictEqual(busy.doc.error.code, 'busy');
        assert.strictEqual(readState(pay).wave, 2);
        assert.strictEqual(r.code, 0, r.all);
        assert.strictEqual(d.code, 0, d.all);
      });
    }

    // A write that fails before anything changed: nothing to roll back.
    if (process.getuid && process.getuid() === 0) console.log('  skip  as root a directory without write permission is still writable');
    else {
      fs.chmodSync(stateFile(pay), 0o444);
      let r;
      try { r = json(['wave', 'shop/pay', '7']); } finally { fs.chmodSync(stateFile(pay), 0o644); }
      it('a write that fails: step_failed, exit 1, rollback none, the state as it was', () => {
        assert.strictEqual(r.code, 1, r.all);
        assert.strictEqual(r.doc.error.code, 'step_failed');
        assert.strictEqual(r.doc.error.rollback, 'none');
        assert.strictEqual(readState(pay).wave, 2);
      });
    }

    // An archived task: reads, never changes.
    const st = readState(pay);
    writeState(pay, { ...st, version: 4, status: 'archived', archive: { date: '2026-12-01', previous: { status: 'done', closed: '2026-11-30' }, sources: [] } });
    const arch = json(['wave', 'shop/pay', '4']);
    const archRead = wsg(['wave', 'shop/pay']);
    it('an archived task: its wave reads, a change is refused', () => {
      assert.strictEqual(arch.code, 2, arch.all);
      assert.match(arch.doc.error.message, /is archived/);
      assert.strictEqual(archRead.out, '2\n');
    });
    it('an archived task refuses writes that would change nothing', () => {
      for (const args of [['wave', 'shop/pay', '2'], ['unblock', 'shop/pay']]) {
        const r = json(args);
        const d = json([...args, '--dry-run']);
        assert.strictEqual(r.code, 2, r.all);
        assert.strictEqual(d.code, 2, d.all);
        assert.match(r.doc.error.message, /is archived/);
        assert.deepStrictEqual(d.doc.error, r.doc.error);
        assert.deepStrictEqual(d.doc.result, r.doc.result);
      }
    });
    writeState(pay, st);
  }

  console.log('wsg block and wsg unblock');
  {
    const ep = path.join(wsRoot, 'shop');
    const cart = path.join(ep, 'cart');
    const auth = path.join(ep, 'auth');
    it('without --reason and --waits: invalid input', () => {
      const r = json(['block', 'shop/cart']);
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.doc.error.message, /--reason T, --waits a,b or both/);
    });
    it('no task named: invalid input', () => assert.strictEqual(wsg(['block']).code, 2));
    const dry = json(['block', 'shop/cart', '--waits', 'auth', '--reason', 'login first', '--dry-run']);
    it('--dry-run --json: the plan, nothing written', () => {
      assert.strictEqual(dry.code, 0, dry.all);
      const r = dry.doc.result;
      assert.deepStrictEqual(Object.keys(r), ['workspace', 'task', 'epic', 'blocked', 'previous', 'changed', 'tasksMdUpdated']);
      assert.deepStrictEqual([r.blocked.reason, r.blocked.waits, r.previous, r.changed], ['login first', ['auth'], null, true]);
      assert.ok(W.isDate(r.blocked.date));
      assert.strictEqual(readState(cart).blocked, undefined);
    });
    const set = wsg(['block', 'shop/cart', '--waits', ' auth, auth ', '--reason', '  login first ']);
    it('sets the record: trimmed, each task once', () => {
      assert.strictEqual(set.code, 0, set.all);
      assert.match(set.out, /Blocked cart/);
      assert.match(set.out, /why: login first/);
      assert.match(set.out, /waits for: auth/);
      const b = readState(cart).blocked;
      assert.deepStrictEqual([b.reason, b.waits], ['login first', ['auth']]);
      assert.ok(noLock(cart) && noLock(ep));
    });
    // The same reason and waits: nothing written, the date kept.
    const st = readState(cart);
    writeState(cart, { ...st, blocked: { ...st.blocked, date: '2026-01-02' } });
    const same = json(['block', 'shop/cart', '--waits', 'auth', '--reason', 'login first']);
    it('the same record: changed false, the date kept', () => {
      assert.strictEqual(same.code, 0, same.all);
      assert.strictEqual(same.doc.result.changed, false);
      assert.strictEqual(readState(cart).blocked.date, '2026-01-02');
    });
    const replaced = json(['block', 'shop/cart', '--reason', 'design first']);
    it('another record replaces it, with today', () => {
      assert.strictEqual(replaced.code, 0, replaced.all);
      assert.deepStrictEqual(replaced.doc.result.previous, { date: '2026-01-02', reason: 'login first', waits: ['auth'] });
      assert.deepStrictEqual(readState(cart).blocked, { date: replaced.doc.result.blocked.date, reason: 'design first' });
      assert.notStrictEqual(replaced.doc.result.blocked.date, '2026-01-02');
    });
    const refusals = [
      [['--waits', 'cart'], /cannot wait for itself/],
      [['--waits', 'nosuch'], /nosuch is no task of the epic shop \(its tasks: auth, pay\)/],
      [['--waits', 'Auth'], /Auth is no task slug/],
      [['--waits', ' , '], /--waits names no task/],
      [['--reason', 'a\nb'], /--reason must be one line/],
      [['--reason', 'x'.repeat(201)], /--reason must be one line of 1 to 200/],
      [['--reason', 'a <!-- b'], /--reason/],
    ];
    for (const [args, re] of refusals) {
      const r = json(['block', 'shop/cart', ...args]);
      const d = json(['block', 'shop/cart', ...args, '--dry-run']);
      it(`block ${JSON.stringify(args.join(' ')).slice(0, 40)}: invalid input, the same document with --dry-run`, () => {
        assert.strictEqual(r.code, 2, r.all);
        assert.strictEqual(r.doc.error.code, 'invalid_input');
        assert.strictEqual(r.doc.error.rollback, 'none');
        assert.match(r.doc.error.message, re);
        assert.deepStrictEqual(d.doc.error, r.doc.error);
        assert.deepStrictEqual(d.doc.result, r.doc.result);
        assert.strictEqual(readState(cart).blocked.reason, 'design first');
      });
    }
    // A circle: auth waits for cart, cart for pay; pay waiting for auth closes it.
    assert.strictEqual(wsg(['block', 'shop/auth', '--waits', 'cart']).code, 0);
    assert.strictEqual(wsg(['block', 'shop/cart', '--waits', 'pay']).code, 0);
    const circle = json(['block', 'shop/pay', '--waits', 'auth']);
    it('a wait that closes a circle: invalid input, the circle named', () => {
      assert.strictEqual(circle.code, 2, circle.all);
      assert.match(circle.doc.error.message, /wait for each other: pay -> auth -> cart -> pay/);
      assert.strictEqual(readState(path.join(ep, 'pay')).blocked, undefined);
    });
    // A done task: blocked no more.
    assert.strictEqual(wsg(['close', 'shop/auth']).code, 0);
    const done = json(['block', 'shop/auth', '--reason', 'x']);
    it('a done task: invalid input', () => {
      assert.strictEqual(done.code, 2, done.all);
      assert.match(done.doc.error.message, /auth is done/);
    });
    it('a done task refuses reapplying the block it already has', () => {
      const args = ['block', 'shop/auth', '--waits', 'cart'];
      const r = json(args);
      const d = json([...args, '--dry-run']);
      assert.strictEqual(r.code, 2, r.all);
      assert.strictEqual(d.code, 2, d.all);
      assert.match(r.doc.error.message, /auth is done/);
      assert.deepStrictEqual(d.doc.error, r.doc.error);
      assert.deepStrictEqual(d.doc.result, r.doc.result);
    });
    const un = json(['unblock', 'shop/auth']);
    it('unblock of a done task removes its record', () => {
      assert.strictEqual(un.code, 0, un.all);
      assert.deepStrictEqual([un.doc.result.blocked, un.doc.result.previous.waits, un.doc.result.changed], [null, ['cart'], true]);
      assert.ok(!('blocked' in readState(auth)));
    });
    const again = wsg(['unblock', 'shop/auth']);
    it('unblock of a task that is not blocked: nothing to do, exit 0', () => {
      assert.strictEqual(again.code, 0, again.all);
      assert.match(again.out, /auth is not blocked: nothing changed/);
    });
    const unDry = json(['unblock', 'shop/cart', '--dry-run']);
    it('unblock --dry-run: the plan, nothing written', () => {
      assert.strictEqual(unDry.code, 0, unDry.all);
      assert.strictEqual(unDry.doc.result.changed, true);
      assert.ok(readState(cart).blocked);
    });
    it('unblock without a task: invalid input', () => assert.strictEqual(wsg(['unblock']).code, 2));
    it('block of a task outside an epic: invalid input', () => {
      const r = json(['block', 'solo', '--reason', 'r']);
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.doc.error.message, /not a task of an epic/);
    });
    assert.strictEqual(wsg(['status', 'shop/auth', 'open']).code, 0);
  }

  finished = true;
  console.log(failed === 0 ? `\n${passed} checks passed, 0 blocks skipped\n` : `\nfailed: ${failed}, ${passed} passed, 0 blocks skipped\n`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.log(`\nFAIL  ${e.stack || e}`);
  process.exitCode = 1;
});
