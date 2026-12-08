'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const W = require('../lib/workspace');
const Lock = require('../lib/lock');

const CLI = path.resolve(__dirname, '../bin/cli.js');

function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-start-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const wsRoot = path.join(tmp, 'ws');
  for (const d of [home, wsRoot]) fs.mkdirSync(d);
  const env = {
    ...process.env,
    HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'),
    WSG_CONFIG: path.join(tmp, 'none'), WS_ROOT: wsRoot, WSG_LANG: 'en', WSG_NO_LAUNCH: '1',
  };
  const run = (args, cwd = tmp, nodeArgs = []) => {
    const r = spawnSync(process.execPath, [...nodeArgs, CLI, ...args], { cwd, encoding: 'utf8', env });
    assert.ifError(r.error);
    return r;
  };
  const json = (args, { code = 0, cwd, nodeArgs } = {}) => {
    const r = run([...args, '--json'], cwd, nodeArgs);
    assert.equal(r.status, code, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const newTask = (slug, epic) => json(['new', slug, '--no-code', '--no-launch', ...(epic ? ['--epic', epic] : [])]).result.workspace;
  const newEpic = (slug) => json(['new', slug, '--kind', 'epic', '--no-launch']).result.workspace;
  return { tmp, run, json, newEpic, newTask };
}

test('wsg start dates a standalone task, preserves the first date and drops it on promote', (t) => {
  const { run, json, newTask } = fixture(t);
  const task = newTask('pay');
  const agents = path.join(task, 'AGENTS.md');
  const templated = fs.readFileSync(agents, 'utf8');
  assert.match(templated, /<!-- wsg:start -->\n.*wsg start \./);
  fs.writeFileSync(agents, templated.replace(/<!-- wsg:start -->[\s\S]*?<!-- \/wsg:start -->\n/, ''));
  json(['refresh', '--ws', task]);
  assert.equal(fs.readFileSync(agents, 'utf8'), templated);

  const dry = json(['start', '.', '--dry-run'], { cwd: task });
  const date = dry.result.started;
  assert.ok(W.isDate(date));
  assert.deepEqual(dry.result, {
    workspace: task, task: 'pay', epic: null, started: date, previous: null, changed: true, tasksMdUpdated: false,
  });
  assert.equal(W.readState(task).started, undefined);
  assert.equal(run(['start', 'pay']).status, 0);
  const original = W.readState(task).started;
  assert.ok(W.isDate(original));
  assert.equal(json(['list']).result.workspaces.find((w) => w.slug === 'pay').started, original);
  const stateFile = path.join(task, W.STATE_FILE);
  fs.writeFileSync(stateFile, W.stateJson({ ...W.readState(task), started: '2026-01-01', custom: true }));
  const raw = fs.readFileSync(stateFile, 'utf8');
  assert.deepEqual(json(['start', task]).result, {
    workspace: task, task: 'pay', epic: null, started: '2026-01-01', previous: '2026-01-01', changed: false, tasksMdUpdated: false,
  });
  assert.equal(fs.readFileSync(stateFile, 'utf8'), raw);
  assert.match(W.stateProblem({ ...W.readState(task), started: '2026-02-30' }), /"started"/);
  const promoted = json(['promote', 'pay']);
  assert.ok(promoted.result.dropped.includes('started'));
  const epic = W.readState(task);
  assert.equal(epic.started, undefined);
  assert.match(W.stateProblem({ ...epic, started: date }), /"started"/);
  assert.doesNotMatch(fs.readFileSync(agents, 'utf8'), /<!-- wsg:start -->/);
});

test('wsg start updates the queue, respects locks and rolls back on a failed tasks.md write', (t) => {
  const { tmp, json, newEpic, newTask } = fixture(t);
  const epic = newEpic('shop');
  const one = newTask('one', 'shop');
  const two = newTask('two', 'shop');
  json(['wave', 'shop/one', '1']);
  json(['wave', 'shop/two', '2']);
  const md = path.join(epic, 'tasks.md');
  const before = fs.readFileSync(md, 'utf8');
  assert.deepEqual(json(['next', 'shop']).result.next.map((x) => x.slug), ['one']);

  for (const ws of [epic, one]) {
    const release = Lock.acquire(ws);
    try {
      assert.equal(json(['start', 'shop/one'], { code: 2 }).error.code, 'busy');
      assert.equal(json(['start', 'shop/one', '--dry-run']).result.tasksMdUpdated, true);
      assert.equal(fs.readFileSync(md, 'utf8'), before);
    } finally {
      release();
    }
  }

  const preload = path.join(tmp, 'fail-tasks-write.js');
  fs.writeFileSync(preload, `
const fs = require('node:fs');
const rename = fs.renameSync;
fs.renameSync = function (from, to) {
  if (to === ${JSON.stringify(md)}) throw new Error('injected tasks.md write failure');
  return rename.call(this, from, to);
};
`);
  const failed = json(['start', 'shop/one'], { code: 1, nodeArgs: ['--require', preload] });
  assert.equal(failed.error.code, 'step_failed');
  assert.equal(failed.error.rollback, 'done');
  assert.equal(W.readState(one).started, undefined);
  assert.equal(fs.readFileSync(md, 'utf8'), before);

  const stateFile = path.join(one, W.STATE_FILE);
  fs.writeFileSync(stateFile, W.stateJson({ ...W.readState(one), custom: true }));
  const started = json(['start', one]).result;
  assert.equal(started.tasksMdUpdated, true);
  assert.equal(W.readState(one).custom, true);
  const listed = json(['list']).result.workspaces.find((w) => w.slug === 'shop').tasks;
  assert.equal(listed.find((x) => x.slug === 'one').started, started.started);
  assert.equal(listed.find((x) => x.slug === 'two').started, null);
  const next = json(['next', 'shop']).result;
  assert.deepEqual(next.started.map((x) => x.slug), ['one']);
  assert.deepEqual(next.next.map((x) => x.slug), ['two']);
  assert.match(fs.readFileSync(md, 'utf8'), /\x60one\/\x60 \(started\)/);

  json(['status', two, 'done']);
  const done = json(['start', two], { code: 2 });
  assert.equal(done.error.code, 'invalid_input');
  assert.equal(done.result.changed, false);
  assert.deepEqual(json(['start', two, '--dry-run'], { code: 2 }).result, done.result);
  json(['archive', one]);
  const archived = json(['start', one], { code: 2 });
  assert.equal(archived.error.code, 'invalid_input');
  assert.equal(archived.result.started, started.started);
  assert.equal(archived.result.changed, false);
  assert.equal(json(['start', epic], { code: 2 }).error.code, 'invalid_input');
});

test('moving out a waited task leaves an unmet wait and a check warning', (t) => {
  const { run, json, newEpic, newTask } = fixture(t);
  const epic = newEpic('shop');
  const task = newTask('pay', 'shop');
  newTask('cart', 'shop');
  const cartDate = json(['start', 'shop/cart']).result.started;
  json(['block', task, '--waits', 'cart']);
  json(['start', task]);
  const moved = json(['move', 'shop/cart', '--out']).result.to.path;
  assert.equal(W.readState(moved).started, cartDate);
  const current = json(['next', 'shop']).result;
  assert.deepEqual(current.waiting[0].waitingFor, ['cart']);
  assert.deepEqual(current.started, []);
  const pay = json(['list']).result.workspaces.find((w) => w.slug === 'shop').tasks[0];
  assert.ok(pay.problems.some((m) => m.includes('waits for cart')));
  for (const ws of [task, epic]) {
    const checked = run(['check', ws]);
    assert.match(checked.stdout + checked.stderr, /waits for cart/);
  }
  json(['unblock', task]);
  assert.deepEqual(json(['next', 'shop']).result.started.map((x) => x.slug), ['pay']);
});
