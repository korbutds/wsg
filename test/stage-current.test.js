'use strict';

// wsg stage current: a task's current stage in its state, apart from its status.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-stage-current-')));
const cli = path.resolve(__dirname, '../bin/cli.js');
const cfg = path.join(root, 'config');
fs.writeFileSync(cfg, '');
const env = { PATH: process.env.PATH, HOME: root, WS_ROOT: root, WSG_LANG: 'en', WSG_CONFIG: cfg };

function run(args, extra = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...extra }, cwd: root, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function json(args, code = 0, extra = {}) {
  const r = run([...args, '--json'], extra);
  assert.equal(r.code, code, r.err + r.out);
  return JSON.parse(r.out);
}
const stateFile = (ws) => path.join(root, ws, '.claude', 'wsg.json');
const readRaw = (ws) => fs.readFileSync(stateFile(ws), 'utf8');
const readState = (ws) => JSON.parse(readRaw(ws));
const writeState = (ws, state) => fs.writeFileSync(stateFile(ws), `${JSON.stringify(state, null, 2)}\n`);
const listed = (slug) => {
  const all = json(['list']).result.workspaces;
  for (const w of all) {
    if (w.slug === slug) return w;
    for (const t of w.tasks) if (t.slug === slug) return t;
  }
  throw new Error(`${slug} is not listed`);
};

let failed = 0;
function test(name, fn) {
  try {
    fn();
    process.stdout.write(`ok - ${name}\n`);
  } catch (e) {
    failed++;
    process.stdout.write(`not ok - ${name}\n${e.stack}\n`);
  }
}

json(['new', 'shop', '--kind', 'epic', '--no-launch']);
json(['new', 'cart', '--epic', 'shop', '--sources', 'none', '--no-launch']);
json(['new', 'single', '--no-code', '--no-launch']);

test('1. writing plan puts "stage": "plan" in the state, reading prints plan; nothing else changes', () => {
  const before = readState('shop/cart');
  const r = run(['stage', 'current', 'shop/cart', 'plan']);
  assert.equal(r.code, 0, r.err);
  const after = readState('shop/cart');
  assert.equal(after.stage, 'plan');
  const { stage, ...rest } = after;
  assert.deepEqual(rest, before);
  const read = run(['stage', 'current', 'shop/cart']);
  assert.equal(read.code, 0, read.err);
  assert.equal(read.out, 'plan\n');
  assert.equal(read.err, '');
});

test('2. the five stages are taken; description and an unknown name are invalid_input, the file untouched', () => {
  for (const stage of ['spec', 'plan', 'implementation', 'review', 'done']) {
    assert.equal(json(['stage', 'current', 'shop/cart', stage]).result.stage, stage);
    assert.equal(readState('shop/cart').stage, stage);
  }
  const raw = readRaw('shop/cart');
  for (const bad of ['description', 'bogus']) {
    const r = json(['stage', 'current', 'shop/cart', bad], 2);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'invalid_input');
    assert.match(r.error.message, /spec, plan, implementation, review, done/);
    assert.equal(readRaw('shop/cart'), raw);
  }
});

test('3. a task without the key reads as not set, null in --json', () => {
  assert.equal(readState('single').stage, undefined);
  const r = run(['stage', 'current', 'single']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'not set\n');
  assert.equal(json(['stage', 'current', 'single']).result.stage, null);
});

test('4. the result has exactly six keys; the same stage again changes nothing', () => {
  json(['stage', 'current', 'single', 'plan']);
  const set = json(['stage', 'current', 'single', 'review']).result;
  assert.deepEqual(Object.keys(set).sort(), ['changed', 'epic', 'previous', 'stage', 'task', 'workspace']);
  assert.deepEqual(set, { workspace: path.join(root, 'single'), task: 'single', epic: null, stage: 'review', previous: 'plan', changed: true });
  const read = json(['stage', 'current', 'shop/cart']).result;
  assert.equal(read.epic, 'shop');
  assert.equal(read.previous, read.stage);
  assert.equal(read.changed, false);
  const mtime = fs.statSync(stateFile('single')).mtimeMs;
  const raw = readRaw('single');
  const same = json(['stage', 'current', 'single', 'review']).result;
  assert.equal(same.changed, false);
  assert.equal(same.previous, 'review');
  assert.equal(fs.statSync(stateFile('single')).mtimeMs, mtime);
  assert.equal(readRaw('single'), raw);
  const text = run(['stage', 'current', 'single', 'review']);
  assert.equal(text.code, 0);
  assert.match(text.out + text.err, /already: nothing changed/);
});

test('5. --dry-run plans the stage and writes nothing', () => {
  const raw = readRaw('single');
  const env1 = json(['stage', 'current', 'single', 'implementation', '--dry-run']);
  assert.equal(env1.dryRun, true);
  assert.equal(env1.result.stage, 'implementation');
  assert.equal(env1.result.previous, 'review');
  assert.equal(env1.result.changed, true);
  assert.equal(readRaw('single'), raw);
  const text = run(['stage', 'current', 'single', 'implementation', '--dry-run']);
  assert.equal(text.code, 0, text.err);
  assert.equal(JSON.parse(text.out).stage, 'implementation');
  assert.equal(readRaw('single'), raw);
});

test('6. list --json and status --json give stage; an epic and a legacy workspace list null', () => {
  json(['stage', 'current', 'shop/cart', 'implementation']);
  assert.equal(listed('cart').stage, 'implementation');
  assert.equal(listed('single').stage, 'review');
  assert.equal(listed('shop').stage, null);
  fs.mkdirSync(path.join(root, 'old-one'));
  fs.writeFileSync(path.join(root, 'old-one', 'CLAUDE.md'), '# old\n');
  const legacy = listed('old-one');
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.stage, null);
  assert.equal(json(['status', 'shop/cart']).result.stage, 'implementation');
  const review = json(['status', 'shop/cart', 'review']).result;
  assert.equal(review.status, 'review');
  assert.equal(review.stage, 'implementation');
  json(['status', 'shop/cart', 'open']);
});

test('7. the stage and the status are independent', () => {
  json(['stage', 'current', 'single', 'done']);
  assert.equal(json(['status', 'single']).result.status, 'open');
  json(['stage', 'current', 'single', 'review']);
  assert.equal(json(['status', 'single', 'done']).result.stage, 'review');
  assert.equal(readState('single').stage, 'review');
  json(['status', 'single', 'open']);
  const closed = json(['close', 'single']).result;
  assert.equal(closed.status, 'done');
  assert.equal(closed.stage, 'review');
  assert.equal(readState('single').stage, 'review');
  json(['status', 'single', 'open']);
});

test('8. an archived task reads its stage, refuses a write, and keeps it through unarchive', () => {
  json(['new', 'shelf', '--epic', 'shop', '--sources', 'none', '--no-launch']);
  json(['stage', 'current', 'shop/shelf', 'review']);
  json(['archive', 'shop/shelf']);
  assert.equal(json(['stage', 'current', 'shop/shelf']).result.stage, 'review');
  const raw = readRaw('shop/shelf');
  const refused = json(['stage', 'current', 'shop/shelf', 'done'], 2);
  assert.equal(refused.error.code, 'invalid_input');
  assert.equal(readRaw('shop/shelf'), raw);
  json(['unarchive', 'shop/shelf']);
  assert.equal(readState('shop/shelf').stage, 'review');
  assert.equal(json(['stage', 'current', 'shop/shelf']).result.stage, 'review');
});

test('9. an epic and a legacy workspace are refused; promote drops the stage', () => {
  for (const args of [['shop'], ['shop', 'plan'], ['old-one'], ['old-one', 'plan']]) {
    assert.equal(json(['stage', 'current', ...args], 2).error.code, 'invalid_input');
  }
  json(['new', 'digest', '--no-code', '--no-launch']);
  json(['stage', 'current', 'digest', 'plan']);
  const r = json(['promote', 'digest']).result;
  assert(r.dropped.includes('stage'), JSON.stringify(r.dropped));
  const state = readState('digest');
  assert.equal(state.kind, 'epic');
  assert.equal(state.stage, undefined);
});

test('10. a stage this wsg does not know reads as it is, with a warning; not a string reads as null', () => {
  json(['new', 'tray', '--no-code', '--no-launch']);
  writeState('tray', { ...readState('tray'), stage: 'triage' });
  const r = json(['stage', 'current', 'tray']);
  assert.equal(r.result.stage, 'triage');
  assert(r.warnings.some((w) => /triage.*doesn't know it/.test(w)), JSON.stringify(r.warnings));
  const text = run(['stage', 'current', 'tray']);
  assert.equal(text.out, 'triage\n');
  assert.match(text.err, /wsg: .*triage/);
  const entry = listed('tray');
  assert.equal(entry.stage, 'triage');
  assert(entry.problems.some((p) => /triage/.test(p)), JSON.stringify(entry.problems));
  const check = run(['check', path.join(root, 'tray')]);
  assert.match(check.out + check.err, /WARN.*\.claude\/wsg\.json: "stage" "triage"/);
  assert.doesNotMatch(check.out + check.err, /FAIL.*stage/);
  // A known one can be written over it.
  assert.equal(json(['stage', 'current', 'tray', 'plan']).result.previous, 'triage');
  writeState('tray', { ...readState('tray'), stage: 5 });
  const five = json(['stage', 'current', 'tray']);
  assert.equal(five.result.stage, null);
  assert(five.warnings.some((w) => /"stage" must be a stage name/.test(w)), JSON.stringify(five.warnings));
  assert.equal(listed('tray').stage, null);
  assert(listed('tray').problems.some((p) => /"stage"/.test(p)));
  writeState('tray', { ...readState('tray'), stage: 'plan' });
});

test('11. a write while the task is locked is busy, nothing written', () => {
  const lock = path.join(root, 'single', '.claude', 'wsg.lock');
  const raw = readRaw('single');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
  try {
    const r = json(['stage', 'current', 'single', 'plan'], 2);
    assert.equal(r.error.code, 'busy');
    // Reading takes no lock.
    assert.equal(json(['stage', 'current', 'single']).result.stage, 'review');
  } finally {
    fs.unlinkSync(lock);
  }
  assert.equal(readRaw('single'), raw);
});

test('no task named, and wsg stage without current, keep their refusals', () => {
  const r = run(['stage', 'current']);
  assert.equal(r.code, 2);
  assert.match(r.err, /name the task: wsg stage current/);
  assert.equal(run(['stage', 'bogus']).code, 2);
});

test('help stage names current, in en and ru', () => {
  assert.match(run(['help', 'stage']).out, /wsg stage current <task> \[spec\|plan\|implementation\|review\|done\]/);
  assert.match(run(['help', 'stage'], { WSG_LANG: 'ru' }).out, /wsg stage current <задача>/);
  assert.match(run(['help', 'stage'], { WSG_LANG: 'ru' }).out, /этап задачи|текущий этап задачи/);
});

fs.rmSync(root, { recursive: true, force: true });
if (failed) {
  process.stdout.write(`${failed} failed\n`);
  process.exit(1);
}
