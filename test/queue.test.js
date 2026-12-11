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
        title: 'pay', previousTitle: 'pay', files: [], tasksMdUpdated: true,
      });
      assert.strictEqual(readState(pay).wave, undefined);
      assert.ok(noLock(pay) && noLock(ep));
      assert.strictEqual(tasksMd(), md);
    });
    const plainDry = wsg(['wave', 'shop/pay', '8', '--dry-run']);
    it('--dry-run: the plan as JSON with errors and warnings', () => {
      assert.strictEqual(plainDry.code, 0, plainDry.all);
      const doc = JSON.parse(plainDry.out);
      assert.strictEqual(doc.wave, 8);
      assert.deepStrictEqual(doc.errors, []);
    });
    const set = wsg(['wave', 'shop/pay', '8']);
    it('sets it: the state and tasks.md updated, no lock left', () => {
      assert.strictEqual(set.code, 0, set.all);
      assert.match(set.out, /pay: wave none -> 8/);
      assert.strictEqual(readState(pay).wave, 8);
      assert.ok(noLock(pay) && noLock(ep));
      assert.match(tasksMd(), /<!-- \/wsg:tasks -->\n<!-- wsg:queue -->[\s\S]*- Wave 8: `pay\/` \(next\)/);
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

  console.log('wsg wave --from-title');
  {
    const ep = epicWith('migration', ['pay', 'foreign']);
    const pay = path.join(ep, 'pay');
    const foreign = path.join(ep, 'foreign');
    const headings = {
      'AGENTS.md': '# ',
      'CLAUDE.md': '# ',
      'README.md': '# pay — ',
      'notes.md': '# Notes: ',
      'checklist.md': '# Checklist: ',
      'spec.md': '# Spec: ',
      'plan.md': '# Plan: ',
      '.learnings/LEARNINGS.md': '# LEARNINGS — ',
      '.learnings/ERRORS.md': '# ERRORS — ',
    };
    const oldTitle = '08. Paiement';
    const suffix = Buffer.from([0x0d, 0x0a, 0xff, 0x0a]);
    const write = (ws, rel, body) => fs.writeFileSync(path.join(ws, rel), body);
    const read = (ws, rel) => fs.readFileSync(path.join(ws, rel));
    const fileBody = (heading, title) => Buffer.concat([Buffer.from(heading + title), suffix]);
    const args = ['wave', 'migration/pay', '--from-title'];
    writeState(pay, { ...readState(pay), title: oldTitle, wave: 8, status: 'done', closed: '2026-12-01' });
    for (const [rel, heading] of Object.entries(headings)) write(pay, rel, fileBody(heading, oldTitle));
    it('previews every matching heading, and rewrites only the first line on a done task', () => {
      const dry = json([...args, '--dry-run']);
      assert.strictEqual(dry.code, 0, dry.all);
      const { wave, previous, title, previousTitle, files, changed } = dry.doc.result;
      assert.deepStrictEqual({ wave, previous, title, previousTitle, changed }, {
        wave: 8, previous: 8, title: 'Paiement', previousTitle: oldTitle, changed: true,
      });
      assert.deepStrictEqual(files, Object.keys(headings));
      assert.strictEqual(readState(pay).title, oldTitle);
      for (const [rel, heading] of Object.entries(headings)) assert.deepStrictEqual(read(pay, rel), fileBody(heading, oldTitle));

      const applied = json(args);
      assert.strictEqual(applied.code, 0, applied.all);
      assert.deepStrictEqual(applied.doc.result, dry.doc.result);
      assert.strictEqual(readState(pay).title, 'Paiement');
      assert.strictEqual(readState(pay).status, 'done');
      assert.strictEqual(readState(pay).wave, 8);
      assert.match(read(ep, 'tasks.md').toString(), /pay\/` TASK-0001 — Paiement/);
      for (const [rel, heading] of Object.entries(headings)) assert.deepStrictEqual(read(pay, rel), fileBody(heading, 'Paiement'));
    });
    it('leaves a divergent first line as it is, even if a later line matches', () => {
      writeState(foreign, { ...readState(foreign), title: '2. Foreign' });
      const body = '# Foreign title\n\n# Notes: 2. Foreign\n';
      write(foreign, 'notes.md', body);
      const r = json(['wave', 'migration/foreign', '--from-title']);
      assert.strictEqual(r.code, 0, r.all);
      assert.ok(!r.doc.result.files.includes('notes.md'));
      assert.ok(r.doc.warnings.some((warning) => warning.includes('notes.md')));
      assert.strictEqual(read(foreign, 'notes.md').toString(), body);
    });
    it('refuses a missing prefix, out-of-range wave, explicit value, standalone task or archived task', () => {
      const solo = path.join(wsRoot, 'solo');
      writeState(solo, { ...readState(solo), title: '2. Solo' });
      assert.match(json(['wave', 'solo', '--from-title']).doc.error.message, /not a task of an epic/);
      assert.match(json([...args, '8']).doc.error.message, /both/);
      const st = readState(pay);
      for (const title of ['Paiement', '0. Pay', '10000. Pay', '2. ']) {
        writeState(pay, { ...st, title });
        const r = json(args);
        const d = json([...args, '--dry-run']);
        assert.strictEqual(r.code, 2, r.all);
        assert.deepStrictEqual(d.doc.result, r.doc.result);
        assert.deepStrictEqual(d.doc.error, r.doc.error);
        assert.strictEqual(readState(pay).title, title);
      }
      writeState(pay, { ...st, title: '2. Pay', version: 4, status: 'archived', archive: {
        date: '2026-12-01', previous: { status: 'done', closed: '2026-11-30' }, sources: [],
      } });
      assert.match(json(args).doc.error.message, /is archived/);
      writeState(pay, st);
    });
    it('migrates the title while leaving a linked plan and its target untouched', () => {
      const ep = epicWith('linked-plan', ['pay']);
      const pay = path.join(ep, 'pay');
      const workspacePlan = path.join(pay, 'plan.md');
      const target = path.join(ep, 'shared-plan.md');
      const body = fileBody('# Plan: ', oldTitle);
      writeState(pay, { ...readState(pay), title: oldTitle });
      fs.writeFileSync(target, body);
      fs.unlinkSync(workspacePlan);
      fs.symlinkSync(target, workspacePlan);
      const args = ['wave', 'linked-plan/pay', '--from-title'];

      const dry = json([...args, '--dry-run']);
      assert.strictEqual(dry.code, 0, dry.all);
      assert.ok(dry.doc.warnings.includes('plan.md: symbolic link left untouched'));
      assert.ok(!dry.doc.result.files.includes('plan.md'));
      assert.strictEqual(readState(pay).title, oldTitle);
      assert.strictEqual(fs.readlinkSync(workspacePlan), target);
      assert.deepStrictEqual(fs.readFileSync(target), body);

      const applied = json(args);
      assert.strictEqual(applied.code, 0, applied.all);
      assert.deepStrictEqual(applied.doc.result, dry.doc.result);
      assert.deepStrictEqual(applied.doc.warnings, dry.doc.warnings);
      assert.strictEqual(readState(pay).title, 'Paiement');
      assert.strictEqual(readState(pay).wave, 8);
      assert.strictEqual(fs.readlinkSync(workspacePlan), target);
      assert.deepStrictEqual(fs.readFileSync(target), body);
    });
    it('refuses a heading symlink or an ancestor symlink before doing any writes', () => {
      writeState(foreign, { ...readState(foreign), title: '2. Foreign' });
      const target = path.join(pay, 'notes.md');
      const saved = fs.readFileSync(target);
      const notes = path.join(foreign, 'notes.md');
      fs.unlinkSync(notes);
      fs.symlinkSync(target, notes);
      const foreignArgs = ['wave', 'migration/foreign', '--from-title'];
      assert.match(json(foreignArgs).doc.error.message, /not a (regular )?file/);
      assert.deepStrictEqual(fs.readFileSync(target), saved);
      fs.unlinkSync(notes);
      const learnings = path.join(foreign, '.learnings');
      fs.renameSync(learnings, `${learnings}.bak`);
      fs.symlinkSync(path.join(pay, '.learnings'), learnings);
      assert.match(json(foreignArgs).doc.error.message, /symlink/);
      assert.strictEqual(readState(foreign).title, '2. Foreign');
      fs.unlinkSync(learnings);
      fs.renameSync(`${learnings}.bak`, learnings);
    });
    const G = require('../lib/generate');
    const rollbackPlan = (() => {
      writeState(pay, { ...readState(pay), title: oldTitle });
      for (const [rel, heading] of Object.entries(headings)) write(pay, rel, fileBody(heading, oldTitle));
      return Q.planWave(pay, readState(pay), undefined, true);
    })();
    const saved = Object.keys(headings).map((rel) => read(pay, rel));
    const oldState = raw(pay);
    const oldTasks = read(ep, 'tasks.md');
    const writeOwned = G.writeOwned;
    let failure;
    try {
      G.writeOwned = (...params) => {
        if (params[1] === 'notes.md') throw new Error('injected heading write failure');
        return writeOwned(...params);
      };
      await Q.applyQueue(pay, rollbackPlan);
    } catch (e) {
      failure = e;
    } finally {
      G.writeOwned = writeOwned;
    }
    it('restores the state and earlier headings when a later heading write fails', () => {
      assert.deepStrictEqual(rollbackPlan.errors, []);
      assert.strictEqual(failure?.rollback, 'done');
      assert.strictEqual(raw(pay), oldState);
      assert.deepStrictEqual(read(ep, 'tasks.md'), oldTasks);
      assert.deepStrictEqual(Object.keys(headings).map((rel) => read(pay, rel)), saved);
    });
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

  console.log('wsg list and wsg next');
  {
    const ep = epicWith('acme', ['api', 'billing', 'cli', 'docs', 'export', 'feed', 'gate']);
    const t = (s) => path.join(ep, s);
    // api, billing: wave 1; cli waits for api; docs is blocked by hand; export is in review; feed is
    // done; gate has no wave.
    for (const [s, n] of [['api', '1'], ['billing', '1'], ['cli', '1'], ['docs', '1'], ['export', '1'], ['feed', '1']]) assert.strictEqual(wsg(['wave', `acme/${s}`, n]).code, 0);
    assert.strictEqual(wsg(['block', 'acme/cli', '--waits', 'api', '--reason', 'the API first']).code, 0);
    assert.strictEqual(wsg(['block', 'acme/docs', '--reason', 'waits for a decision']).code, 0);
    assert.strictEqual(wsg(['status', 'acme/export', 'review']).code, 0);
    assert.strictEqual(wsg(['close', 'acme/feed']).code, 0);
    const list = json(['list']);
    const epic = list.doc.result.workspaces.find((w) => w.slug === 'acme');
    const of = (s) => epic.tasks.find((x) => x.slug === s);
    it('list --json: queue fields on every task of the epic', () => {
      assert.deepStrictEqual(epic.tasks.map((x) => [x.slug, x.queue]),
        [['api', 'next'], ['billing', 'next'], ['cli', 'waiting'], ['docs', 'blocked'], ['export', null], ['feed', null], ['gate', 'ready']]);
      assert.deepStrictEqual(of('cli').waitingFor, ['api']);
      assert.deepStrictEqual(of('cli').blocked.waits, ['api']);
      assert.deepStrictEqual(of('docs').blocked, { date: of('docs').blocked.date, reason: 'waits for a decision', waits: [] });
      assert.strictEqual(of('gate').wave, null);
      assert.strictEqual(of('api').wave, 1);
      assert.strictEqual(epic.wave, null);
      assert.strictEqual(epic.queue, null);
      assert.deepStrictEqual(epic.waitingFor, []);
    });
    const solo = list.doc.result.workspaces.find((w) => w.slug === 'solo');
    it('list --json: a standalone task has null and []', () => {
      assert.deepStrictEqual([solo.wave, solo.blocked, solo.queue, solo.waitingFor], [null, null, null, []]);
    });
    const plain = wsg(['list']);
    it('list: [wave N], [waits ...], [blocked], (next)', () => {
      assert.match(plain.out, /^ {2}api \[wave 1\] \(next\) TASK-0001$/m);
      assert.match(plain.out, /^ {2}cli \[wave 1\] \[waits api\] TASK-0003$/m);
      assert.match(plain.out, /^ {2}docs \[wave 1\] \[blocked\] TASK-0004$/m);
      assert.match(plain.out, /^ {2}gate TASK-0007$/m);
    });
    epicWith('plain', ['one', 'two']);
    it('list: no (next) in an epic that keeps no queue', () => assert.match(wsg(['list']).out, /^plain \(epic\)\n {2}one TASK-0001\n {2}two TASK-0002\n/m));
    const next = json(['next', 'acme']);
    it('next --json: next, ready, waiting, blocked', () => {
      assert.strictEqual(next.code, 0, next.all);
      const r = next.doc.result;
      assert.deepStrictEqual(Object.keys(r), ['workspace', 'epic', 'wave', 'next', 'ready', 'started', 'waiting', 'blocked']);
      assert.deepStrictEqual([r.workspace, r.epic, r.wave], [ep, 'acme', 1]);
      const slugs = (xs) => xs.map((x) => x.slug);
      assert.deepStrictEqual([slugs(r.next), slugs(r.ready), slugs(r.started), slugs(r.waiting), slugs(r.blocked)],
        [['api', 'billing'], ['api', 'billing', 'gate'], [], ['cli'], ['docs']]);
      assert.deepStrictEqual(Object.keys(r.next[0]), ['slug', 'path', 'title', 'description', 'ticket', 'code', 'wave', 'queue', 'blocked', 'waitingFor']);
      assert.strictEqual(r.next[0].path, t('api'));
    });
    it('next agrees with list', () => {
      for (const x of next.doc.result.ready) assert.strictEqual(x.queue, of(x.slug).queue);
    });
    it('next via an epic symlink returns the same epic and task paths as list', () => {
      const alias = path.join(wsRoot, 'acme-alias');
      fs.symlinkSync(ep, alias, 'dir');
      for (const args of [['next', 'acme-alias'], ['next', '--ws', alias]]) {
        const r = json(args);
        assert.strictEqual(r.code, 0, r.all);
        assert.deepStrictEqual(r.doc.result, next.doc.result);
      }
    });
    const plainNext = wsg(['next', 'acme']);
    it('next: a line per next task, then what waits', () => {
      assert.strictEqual(plainNext.code, 0, plainNext.all);
      assert.strictEqual(plainNext.out, 'api\nbilling\n  cli waits for api\n  docs is blocked: waits for a decision\n');
    });
    it('next from inside a task, from the epic, with --ws', () => {
      assert.deepStrictEqual(json(['next'], { cwd: t('cli') }).doc.result.next.map((x) => x.slug), ['api', 'billing']);
      assert.strictEqual(json(['next'], { cwd: ep }).doc.result.epic, 'acme');
      assert.strictEqual(json(['next', '--ws', 'acme']).doc.result.epic, 'acme');
    });
    it('next with <epic> and --ws: invalid input', () => assert.strictEqual(json(['next', 'acme', '--ws', 'acme']).code, 2));
    it('next with an explicit task, by path or --ws: invalid input', () => {
      for (const args of [['next', t('cli')], ['next', '--ws', 'acme/cli']]) {
        const r = json(args);
        assert.strictEqual(r.code, 2, r.all);
        assert.strictEqual(r.doc.error.code, 'invalid_input');
      }
    });
    it('next of a standalone task: invalid input', () => {
      const r = json(['next', 'solo']);
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.doc.error.message, /name an epic to read its queue/);
    });
    it('next outside a workspace: invalid input', () => assert.strictEqual(json(['next'], { cwd: tmp }).code, 2));
    // Closing the waited task makes the waiting one ready; the wave of next stays the lowest.
    assert.strictEqual(wsg(['close', 'acme/api']).code, 0);
    const after = json(['next', 'acme']).doc.result;
    it('closing a waited task moves the waiting one to next', () => {
      assert.deepStrictEqual(after.next.map((x) => x.slug), ['billing', 'cli']);
      assert.deepStrictEqual(after.waiting, []);
    });
    // Nothing ready: exit 0, next [].
    for (const s of ['billing', 'cli', 'gate']) assert.strictEqual(wsg(['close', `acme/${s}`]).code, 0);
    const none = json(['next', 'acme']);
    const nonePlain = wsg(['next', 'acme']);
    it('nothing ready: exit 0, next [], wave null', () => {
      assert.strictEqual(none.code, 0, none.all);
      assert.deepStrictEqual([none.doc.result.next, none.doc.result.wave], [[], null]);
      assert.match(nonePlain.out, /^Nothing is ready in acme\n/);
    });
    // A wait for a task no longer in the epic: still waits, and list says so.
    const { closed: _closed, ...gw } = readState(t('gate'));
    writeState(t('gate'), { ...gw, status: 'open', blocked: { date: '2026-12-08', waits: ['gone'] } });
    const dangling = json(['list']).doc.result.workspaces.find((w) => w.slug === 'acme').tasks.find((x) => x.slug === 'gate');
    it('a wait for no task of the epic: waiting, and a problem', () => {
      assert.strictEqual(dangling.queue, 'waiting');
      assert.deepStrictEqual(dangling.waitingFor, ['gone']);
      assert.match(dangling.problems.join('\n'), /waits for gone, which is no task of its epic/);
    });
    // An unreadable task: listed with null and [], waited for, never finished.
    fs.writeFileSync(stateFile(t('docs')), '{ broken');
    const broken = json(['list']).doc.result.workspaces.find((w) => w.slug === 'acme').tasks.find((x) => x.slug === 'docs');
    it('an unreadable task: null queue and wave, [] waitingFor', () => {
      assert.deepStrictEqual([broken.queue, broken.wave, broken.blocked, broken.waitingFor], [null, null, null, []]);
    });
  }

  it('nested standalone and foreign tasks cannot be next, complete waits or be used in a new wait', () => {
    const ep = epicWith('local', ['actual', 'dependent', 'foreign', 'standalone']);
    const at = (slug) => path.join(ep, slug);
    const { epic: _epic, ...standalone } = readState(at('standalone'));
    writeState(at('standalone'), standalone);
    const foreign = { ...readState(at('foreign')), epic: { slug: 'other' }, wave: 1 };
    writeState(at('foreign'), foreign);
    assert.strictEqual(json(['next', 'local']).doc.result.next.map((x) => x.slug).join(), 'actual,dependent');
    for (const slug of ['foreign', 'standalone']) {
      const args = ['block', 'local/dependent', '--waits', slug];
      const r = json(args);
      const d = json([...args, '--dry-run']);
      assert.strictEqual(r.code, 2, r.all);
      assert.strictEqual(d.code, 2, d.all);
      assert.match(r.doc.error.message, /is no task of the epic local/);
      assert.deepStrictEqual(d.doc.error, r.doc.error);
      assert.deepStrictEqual(d.doc.result, r.doc.result);
    }
    for (const args of [['wave', 'local/foreign', '1'], ['wave', 'local/foreign', '2']]) {
      const r = json(args);
      const d = json([...args, '--dry-run']);
      assert.strictEqual(r.code, 2, r.all);
      assert.strictEqual(d.code, 2, d.all);
      assert.deepStrictEqual(d.doc.error, r.doc.error);
      assert.deepStrictEqual(d.doc.result, r.doc.result);
    }
    assert.strictEqual(json(['next'], { cwd: at('foreign') }).code, 2);
    for (const state of [standalone, foreign]) writeState(at(state.slug), { ...state, status: 'done' });
    writeState(at('dependent'), { ...readState(at('dependent')), blocked: { date: '2026-12-08', waits: ['foreign', 'standalone'] } });
    const waiting = json(['next', 'local']).doc.result.waiting;
    assert.strictEqual(waiting.length, 1);
    assert.deepStrictEqual(waiting[0].waitingFor, ['foreign', 'standalone']);
  });
  it('queue writes resolve the real task parent and refuse a parent without epic state', () => {
    const ep = path.join(wsRoot, 'local');
    const task = path.join(ep, 'actual');
    const alias = path.join(tmp, 'actual-link');
    fs.symlinkSync(task, alias, 'dir');
    assert.strictEqual(json(['wave', alias, '2']).code, 0);
    assert.strictEqual(readState(task).wave, 2);
    const orphan = path.join(tmp, 'orphan');
    fs.cpSync(task, orphan, { recursive: true });
    const args = ['wave', orphan, '2'];
    const r = json(args);
    const d = json([...args, '--dry-run']);
    assert.strictEqual(r.code, 2, r.all);
    assert.strictEqual(d.code, 2, d.all);
    assert.match(r.doc.error.message, /is not an epic/);
    assert.deepStrictEqual(d.doc.error, r.doc.error);
    assert.deepStrictEqual(d.doc.result, r.doc.result);
  });

  console.log('\ntasks.md queue rendering');
  {
    const epic = epicWith('render-queue', ['api', 'billing', 'cli']);
    const md = path.join(epic, 'tasks.md');
    const read = () => fs.readFileSync(md, 'utf8');
    const put = (text) => fs.writeFileSync(md, text);
    const refresh = (env) => json(['refresh'], { cwd: epic, env });
    const G = require(path.join(ROOT, 'lib', 'generate.js'));
    const open = '<!-- wsg:queue -->';
    const close = '<!-- /wsg:queue -->';
    const queue = () => G.blockLines(read(), 'queue').join('\n');
    const sample = `\n\`\`\`md\n${open}\nExample marker\n${close}\n\`\`\`\n`;
    put(read().replace('## Other tasks', `${sample}\n## Other tasks`).concat('\n- ACME-1 one\n- ACME-2 two\n'));
    it('an epic without waves or blocks has no generated queue', () => {
      const before = read();
      const r = refresh();
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(G.blockLines(read(), 'queue'), null);
      assert.strictEqual(read(), before);
    });
    it('first render after the tasks marker; tracker reorder still parses', () => {
      const r = json(['wave', 'render-queue/cli', '1']);
      assert.strictEqual(r.code, 0, r.all);
      assert.ok(read().includes(`<!-- /wsg:tasks -->\n${open}`));
      assert.ok(read().includes(sample));
      const reordered = json(['reorder', 'ACME-2', '--to', '1'], { cwd: epic });
      assert.strictEqual(reordered.code, 0, reordered.all);
      assert.ok(read().includes('- ACME-2 two\n- ACME-1 one\n'));
    });
    it('restores missing markers before a tracker section even without a title', () => {
      const before = read();
      const tracker = '## other tasks (synced 2026-12-08 via tracker)\r\n\r\n- ACME-1 one\r\n- ACME-2 two\r\n';
      try {
        put(tracker);
        const r = refresh();
        assert.strictEqual(r.code, 0, r.all);
        assert.match(read(), /^<!-- wsg:tasks -->[\s\S]*<!-- \/wsg:tasks -->\n<!-- wsg:queue -->/);
        assert.ok(read().endsWith(`${close}\n\n${tracker}`));
        const reordered = json(['reorder', 'ACME-2', '--to', '1'], { cwd: epic });
        assert.strictEqual(reordered.code, 0, reordered.all);
        assert.ok(read().endsWith('- ACME-2 two\r\n- ACME-1 one\r\n'));
        const hidden = json(['hide', 'ACME-1'], { cwd: epic });
        assert.strictEqual(hidden.code, 0, hidden.all);
        assert.match(read(), /<!-- hidden: ACME-1 -->/);
      } finally {
        put(before);
      }
    });
    it('a tasks pair under the tracker heading refuses a first queue render before changing state', () => {
      const before = read();
      const cli = path.join(epic, 'cli');
      const state = raw(cli);
      const custom = '## Other tasks\n\n- ACME-1 one\n\n<!-- wsg:tasks -->\n- `cli/`\n<!-- /wsg:tasks -->\n';
      try {
        put(custom);
        const r = json(['wave', 'render-queue/cli', '2']);
        assert.strictEqual(r.code, 2, r.all);
        assert.match(r.doc.error.message, /markers overlap "## Other tasks"/);
        assert.strictEqual(read(), custom);
        assert.strictEqual(raw(cli), state);
      } finally {
        put(before);
      }
    });
    it('moves with the owner markers, keeps their notes, and refresh is language independent', () => {
      const before = '## Порядок\n\n<!-- Wave notes -->\n';
      const after = '\nРефакторинг: шаг S3 идет первым.\n\n';
      const block = `${open}\n${queue()}\n${close}`;
      put(read().replace(`${block}\n`, '').replace('## Status', `${before}${block}${after}## Status`));
      const reason = 'Needs ``` and <tags>.';
      const r = json(['block', 'render-queue/cli', '--waits', 'api', '--reason', reason]);
      assert.strictEqual(r.code, 0, r.all);
      assert.ok(queue().includes('`cli/` (waits for `api/`: Needs \\`\\`\\` and \\<tags\\>.)'));
      assert.ok(read().includes(`${before}${open}\n${queue()}\n${close}${after}`));
      const once = read();
      for (const lang of ['en', 'ru']) {
        const again = refresh({ WSG_LANG: lang });
        assert.strictEqual(again.code, 0, again.all);
        assert.strictEqual(read(), once);
      }
    });
    it('reorder and close update ranks and waits, with the waiting record kept', () => {
      assert.strictEqual(wsg(['wave', 'render-queue/billing', '1']).code, 0);
      assert.strictEqual(wsg(['reorder', 'cli', '--to', '1'], { cwd: epic }).code, 0);
      assert.match(queue(), /- Wave 1: `cli\/` .*?, `billing\/` \(next\)/);
      const cli = path.join(epic, 'cli');
      const waitingState = raw(cli);
      const r = json(['close', 'render-queue/api']);
      assert.strictEqual(r.code, 0, r.all);
      assert.match(queue(), /- Wave 1: `cli\/` \(next\), `billing\/` \(next\)/);
      assert.strictEqual(raw(cli), waitingState);
      assert.ok(!queue().includes('`api/`'));
    });
    it('archive hides a task, including its wave and block again after unarchive', () => {
      const cli = path.join(epic, 'cli');
      const before = readState(cli);
      const archived = json(['archive', 'render-queue/cli']);
      assert.strictEqual(archived.code, 0, archived.all);
      assert.ok(!queue().includes('`cli/`'));
      assert.deepStrictEqual([readState(cli).wave, readState(cli).blocked], [before.wave, before.blocked]);
      const restored = json(['unarchive', 'render-queue/cli']);
      assert.strictEqual(restored.code, 0, restored.all);
      assert.match(queue(), /`cli\/` \(next\)/);
      assert.deepStrictEqual([readState(cli).wave, readState(cli).blocked], [before.wave, before.blocked]);
    });
    it('malformed marker pairs or a symlink are refused before writing state', () => {
      const before = read();
      const contents = queue();
      const cli = path.join(epic, 'cli');
      const state = raw(cli);
      function refused(message) {
        const r = json(['wave', 'render-queue/cli', '2']);
        assert.strictEqual(r.code, 2, r.all);
        assert.match(r.doc.error.message, message);
        assert.strictEqual(raw(cli), state);
      }
      try {
        const overlap = before.replace('<!-- /wsg:tasks -->', `${open}\n${close}\n<!-- /wsg:tasks -->`);
        put(overlap);
        refused(/markers overlap/);
        assert.strictEqual(read(), overlap);
        const half = before.replace(`\n${contents}\n${close}`, '');
        put(half);
        refused(/block has 1 opening and 0 closing markers/);
        assert.strictEqual(read(), half);
        const outside = path.join(tmp, 'outside-tasks.md');
        fs.renameSync(md, outside);
        fs.symlinkSync(outside, md);
        refused(/is not a regular file/);
        assert.strictEqual(fs.readFileSync(outside, 'utf8'), half);
      } finally {
        if (fs.lstatSync(md).isSymbolicLink()) fs.unlinkSync(md);
        put(before);
      }
    });
    it('the queue markers remain after all queue fields are removed', () => {
      for (const s of ['billing', 'cli']) assert.strictEqual(json(['wave', `render-queue/${s}`, 'none']).code, 0);
      assert.strictEqual(json(['unblock', 'render-queue/cli']).code, 0);
      assert.strictEqual(queue(), 'No waves or blocks set.');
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
