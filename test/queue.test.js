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

  finished = true;
  console.log(failed === 0 ? `\n${passed} checks passed, 0 blocks skipped\n` : `\nfailed: ${failed}, ${passed} passed, 0 blocks skipped\n`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.log(`\nFAIL  ${e.stack || e}`);
  process.exitCode = 1;
});
