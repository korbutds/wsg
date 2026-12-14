'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-stages-')));
const cli = path.resolve(__dirname, '../bin/cli.js');
const cfg = path.join(root, 'config');
const env = { PATH: process.env.PATH, HOME: root, WS_ROOT: root, WSG_LANG: 'en', WSG_CONFIG: cfg };
const opts = { env, cwd: root, encoding: 'utf8' };
function call(args, code = 0) {
  const r = spawnSync(process.execPath, [cli, ...args, '--json'], opts);
  assert.equal(r.status, code, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}
const set = (ws, scope, stage, ...flags) => call(['stage', 'set', ...ws, '--scope', scope, '--stage', stage, ...flags]).result;
const get = (ws, ...flags) => call(['stage', 'get', ...ws, ...flags]).result.stages;
const read = (file) => fs.readFileSync(file, 'utf8');
const old = '- Planning — a separate subagent on a fast model; implementation and review — on a strong one.';
const continuation = '  The reviewer runs in a fresh context, not as a fork: otherwise it defends its own decisions.';

async function main() {
  const original = '#!/bin/sh\n# local shell config\nexport OTHER="retained"\nreturn 0\n';
  const realConfig = cfg + '.real';
  fs.writeFileSync(realConfig, original);
  fs.symlinkSync(realConfig, cfg);
  const project = ['shop'];
  const task = ['shop/cart'];
  const standalone = ['single'];
  call(['new', 'shop', '--kind', 'epic', '--no-launch']);
  call(['new', 'cart', '--epic', 'shop', '--sources', 'none', '--no-launch']);
  call(['new', 'single', '--no-code', '--no-launch']);
  call(['new', 'with-spec', '--spec', '--no-launch']);
  for (const [provider, models] of [['claude', ['fable', 'fable', 'opus', 'fable', 'haiku']], ['codex', ['astra', 'astra', 'astra', 'astra', null]]]) {
    const stages = get([], '--scope', 'global', '--provider', provider);
    assert.deepEqual(Object.values(stages).map((r) => r.effective.model), models);
    for (const r of Object.values(stages)) {
      assert.deepEqual(r.local, {});
      assert.deepEqual(Object.values(r.source), ['builtin', 'builtin', 'builtin', 'builtin']);
      assert.equal(r.effective.level, null);
    }
    assert.equal(stages.description.needsModel, provider === 'codex');
    assert.deepEqual(Object.keys(stages), ['spec', 'plan', 'implementation', 'review', 'description']);
  }
  // A spec task starts with no stage: wsg new --spec writes none.
  const specTask = ['with-spec'];
  const specState = path.join(root, 'with-spec', '.claude', 'wsg.json');
  assert.equal(Object.hasOwn(JSON.parse(read(specState)), 'stage'), false);
  assert.equal(call(['stage', 'current', ...specTask]).result.stage, null);
  // Settings saved before spec was a stage carry no spec key: they read as before.
  const oldTarget = { [JSON.stringify(['claude', null])]: { model: 'old-plan', levels: { claude: 'low' } } };
  fs.writeFileSync(specState, JSON.stringify({ ...JSON.parse(read(specState)), stageSettings: {
    plan: { provider: 'claude', targets: oldTarget }, review: { targets: { [JSON.stringify(['codex', null])]: { model: 'old-review' } } },
  } }));
  const legacy = get(specTask, '--provider', 'codex');
  assert.equal(legacy.plan.effective.provider, 'claude');
  assert.equal(legacy.plan.effective.model, 'old-plan');
  assert.equal(legacy.plan.source.model, 'task');
  assert.equal(legacy.review.effective.model, 'old-review');
  assert.equal(legacy.implementation.source.model, 'builtin');
  assert.deepEqual(legacy.spec.local, {});
  assert.equal(legacy.spec.effective.provider, 'codex');
  assert.equal(legacy.spec.effective.model, 'astra');
  assert.equal(legacy.spec.source.model, 'builtin');
  const payload = "'$HOME `touch unexpected` $(touch unexpected)";
  set([], 'global', 'description', '--for-provider', 'codex', '--model', payload);
  assert.equal(get(task, '--provider', 'codex').description.effective.model, payload);
  assert.equal(get(task, '--provider', 'claude').description.effective.model, 'haiku');
  assert.equal(fs.existsSync(path.join(root, 'unexpected')), false);
  assert(fs.lstatSync(cfg).isSymbolicLink());
  assert.equal(read(cfg).replace(/^WSG_STAGE_SETTINGS=.* # managed by wsg stage\n/m, ''), original);
  const current = ['--provider', 'codex', '--agent', 'profile-A'];
  const defaultProfile = get(task, ...current).plan;
  for (const candidate of ['claude', 'codex']) {
    const inspected = get(task, ...current, '--for-provider', candidate).plan;
    assert.deepEqual(inspected.effective, defaultProfile.effective);
    assert.equal(inspected.preview.agent, candidate === 'codex' ? 'profile-A' : null);
  }
  assert.equal(call(['stage', 'get', ...task, '--for-agent', 'profile-B'], 2).error.code, 'invalid_input');
  const stateFile = path.join(root, ...project, '.claude', 'wsg.json');
  const state = JSON.parse(read(stateFile));
  fs.writeFileSync(stateFile, JSON.stringify({ ...state, other: ['untouched'] }));
  set(project, 'project', 'plan', '--provider', 'claude', '--model', 'fable-x', '--level', 'high');
  assert.deepEqual(JSON.parse(read(stateFile)).other, ['untouched']);
  assert.equal(get(task, '--provider', 'codex').plan.effective.provider, 'claude');
  const pre = get(task, '--provider', 'codex').plan;
  assert.equal(pre.effective.level, 'high');
  assert.equal(pre.source.model, 'project');
  assert.deepEqual(pre.local, {});
  set(task, 'task', 'plan', '--level', 'agent');
  assert.equal(get(task).plan.effective.level, null);
  assert.equal(get(task).plan.source.level, 'task');
  set(task, 'task', 'plan', '--inherit', 'level');
  assert.equal(get(task).plan.effective.level, 'high');
  set(task, 'task', 'plan', '--model', 'different');
  assert.equal(get(task).plan.effective.level, null);
  set(task, 'task', 'plan', '--inherit', 'model');
  set(task, 'task', 'plan', '--provider', 'codex');
  assert.equal(get(task).plan.effective.model, 'astra');
  assert.equal(get(task).plan.effective.level, null);
  set(task, 'task', 'plan', '--inherit', 'provider');
  assert.equal(get(task).plan.effective.model, 'fable-x');
  assert.equal(get(standalone, '--provider', 'claude').plan.effective.model, 'fable');
  set(task, 'task', 'plan', '--for-provider', 'codex', '--agent', 'profile-A', '--model', 'profile-model');
  const configured = get(task, '--for-provider', 'codex', '--for-agent', 'profile-A').plan;
  assert.equal(configured.effective.provider, 'claude');
  assert.equal(configured.preview.model, 'profile-model');
  set(task, 'task', 'plan', '--provider', 'codex', '--agent', 'profile-A');
  assert.equal(get(task).plan.effective.model, 'profile-model');
  set(task, 'task', 'plan', '--agent', 'profile-B');
  assert.equal(get(task).plan.effective.model, null);
  set(task, 'task', 'plan', '--provider', 'custom', '--agent', 'custom:tool');
  assert.equal(get(task).plan.needsModel, true);

  const before = read(stateFile);
  for (const invalid of [['--inherit', 'unknown'], ['--provider', 'bad'], ['--model', 'new', '--inherit', 'model']]) {
    assert.equal(call(['stage', 'set', ...project, '--scope', 'project', '--stage', 'plan', ...invalid], 2).error.code, 'invalid_input');
    assert.equal(read(stateFile), before);
  }
  await Promise.all(['review', 'implementation'].map((stage) => exec(process.execPath, [cli, 'stage', 'set', '--scope', 'global', '--stage', stage, '--for-provider', 'codex', '--model', stage], opts)));
  assert.equal(get([], '--provider', 'codex').review.effective.model, 'review');
  assert.equal(get([], '--provider', 'codex').implementation.effective.model, 'implementation');
  assert.equal(read(cfg).split('managed by wsg stage').length, 2);
  const validConfig = read(cfg);
  const shadowed = validConfig.replace('return 0', 'unset WSG_STAGE_SETTINGS\nreturn 0');
  fs.writeFileSync(cfg, shadowed);
  assert.equal(call(['stage', 'set', '--scope', 'global', '--stage', 'review', '--provider', 'claude'], 2).error.code, 'invalid_input');
  assert.equal(read(cfg), shadowed);
  fs.writeFileSync(cfg, validConfig);

  // spec is a stage of its own at every level and never inherits from plan.
  const asClaude = ['--provider', 'claude'];
  assert.equal(get(project, ...asClaude).plan.effective.model, 'fable-x');
  assert.equal(get(project, ...asClaude).spec.effective.model, 'fable');
  assert.equal(get(project, ...asClaude).spec.source.model, 'builtin');
  assert.equal(get(project, ...asClaude).spec.effective.level, null);
  set([], 'global', 'spec', '--for-provider', 'claude', '--model', 'spec-global');
  assert.equal(get([], '--scope', 'global', ...asClaude).spec.source.model, 'global');
  assert.equal(get(standalone, ...asClaude).spec.effective.model, 'spec-global');
  assert.equal(get(standalone, ...asClaude).plan.effective.model, 'fable');
  assert.equal(get(standalone, ...asClaude).plan.source.model, 'builtin');
  set(project, 'project', 'spec', '--provider', 'claude', '--model', 'spec-project', '--level', 'low');
  assert.equal(get(task, '--provider', 'codex').spec.effective.provider, 'claude');
  assert.equal(get(task, '--provider', 'codex').spec.effective.model, 'spec-project');
  assert.equal(get(task, '--provider', 'codex').spec.source.model, 'project');
  assert.equal(get(project, ...asClaude).plan.effective.model, 'fable-x');
  set(task, 'task', 'spec', '--level', 'high');
  assert.equal(get(task).spec.effective.level, 'high');
  assert.equal(get(task).spec.source.level, 'task');
  set(task, 'task', 'spec', '--level', 'agent');
  assert.equal(get(task).spec.effective.level, null);
  assert.equal(get(task).spec.source.level, 'task');
  set(task, 'task', 'spec', '--inherit', 'level');
  assert.equal(get(task).spec.effective.level, 'low');
  assert.equal(get(task).spec.source.level, 'project');
  set(task, 'task', 'spec', '--model', 'spec-task');
  const own = get(task).spec;
  assert.equal(own.effective.model, 'spec-task');
  assert.equal(own.source.model, 'task');
  assert.equal(own.local.model, 'spec-task');
  assert.equal(get(task).plan.effective.provider, 'custom');
  set(task, 'task', 'spec', '--inherit', 'model');
  assert.equal(get(task).spec.effective.model, 'spec-project');
  set(task, 'task', 'spec', '--for-provider', 'codex', '--model', 'spec-codex');
  assert.equal(get(task).spec.effective.provider, 'claude');
  assert.equal(get(task, '--for-provider', 'codex').spec.preview.model, 'spec-codex');
  set(task, 'task', 'spec', '--provider', 'codex');
  assert.equal(get(task).spec.effective.model, 'spec-codex');
  set(task, 'task', 'spec', '--inherit', 'provider');
  assert.equal(get(task).spec.effective.provider, 'claude');
  assert.equal(get(task).spec.effective.model, 'spec-project');
  for (const lang of ['en', 'ru']) {
    const help = spawnSync(process.execPath, [cli, 'help', 'stage'], { ...opts, env: { ...env, WSG_LANG: lang } });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /--stage spec\|plan\|implementation\|review\|description/);
  }

  for (const slug of ['single', 'with-spec', 'shop/cart']) {
    assert(read(path.join(root, slug, 'AGENTS.md')).includes('<!-- wsg:stage-models -->'));
    assert(read(path.join(root, slug, 'plan.md')).includes('FILL IN'));
    assert.equal(read(path.join(root, slug, 'CLAUDE.md')).includes(old), false);
  }
  assert(read(path.join(root, 'with-spec', 'plan.md')).includes('approved spec.md'));
  // The stage table has a row for spec and one for plan; refresh rewrites a table of an older wsg.
  const singleAgents = path.join(root, 'single', 'AGENTS.md');
  for (const slug of ['single', 'with-spec']) {
    const text = read(path.join(root, slug, 'AGENTS.md'));
    assert(text.includes('| Spec | Fable | Astra |\n| Plan | Fable | Astra |'));
    assert(!text.includes('Plan or spec'));
  }
  fs.writeFileSync(singleAgents, read(singleAgents).replace('| Spec | Fable | Astra |\n| Plan |', '| Plan or spec |'));
  assert(read(singleAgents).includes('| Plan or spec | Fable | Astra |'));
  call(['refresh', '--ws', 'single']);
  assert(read(singleAgents).includes('| Spec | Fable | Astra |\n| Plan | Fable | Astra |'));
  assert(!read(singleAgents).includes('Plan or spec'));
  assert(!read(path.join(root, 'single', 'plan.md')).includes('spec.md'));
  const ws = path.join(root, ...task);
  const agents = path.join(ws, 'AGENTS.md');
  const claude = path.join(ws, 'CLAUDE.md');
  const epicClaude = path.join(root, 'shop', 'CLAUDE.md');
  const plan = path.join(ws, 'plan.md');
  const preserved = Buffer.from('Approved plan\r\n\r\n## Реализация\r\n');
  fs.writeFileSync(plan, preserved);
  fs.writeFileSync(agents, read(agents).replace(/<!-- wsg:stage-models -->[\s\S]*?<!-- \/wsg:stage-models -->\n/, ''));
  const edited = '- Planning uses a fast model for a first pass.';
  const author = '\nOwner content\n' + edited + '\n\n```md\n' + old + '\n```\n';
  fs.appendFileSync(claude, old + '\n' + continuation + '\n' + author);
  fs.appendFileSync(epicClaude, old + '\n' + continuation + '\n');
  const preMigration = read(claude);
  const check = (code = 0) => JSON.stringify(call(['check', ...task], code).result);
  assert.match(check(), /AGENTS.md: the stage-models block is missing/);
  assert.match(check(), /\.\.\/CLAUDE.md:\d+/);
  const dry = call(['refresh', '--ws', ...task, '--dry-run']);
  assert(dry.result.files.includes(claude));
  assert(dry.warnings.some((w) => w.includes(edited)));
  assert.equal(read(claude), preMigration);
  assert(read(epicClaude).includes(old));
  call(['refresh', '--ws', ...project]);
  call(['refresh', '--ws', ...task]);
  assert(!read(epicClaude).includes(old));
  assert.equal(read(claude), preMigration.replace(old + '\n' + continuation + '\n', ''));
  assert.deepEqual(fs.readFileSync(plan), preserved);
  assert.deepEqual(call(['refresh', '--ws', ...task]).result.files, []);
  assert(!check().includes('stage-models block is missing'));
  assert(check().includes(edited));
  fs.renameSync(epicClaude, epicClaude + '.owner');
  fs.symlinkSync(epicClaude + '.owner', epicClaude);
  assert(call(['refresh', '--ws', ...task]).warnings.some((w) => /\.\.\/CLAUDE.md: stage instructions were not checked/.test(w)));
  assert.match(check(), /\.\.\/CLAUDE.md: stage instructions were not checked/);
  assert(fs.lstatSync(epicClaude).isSymbolicLink());
  fs.renameSync(plan, plan + '.owner');
  fs.symlinkSync(plan + '.owner', plan);
  const refreshed = call(['refresh', '--ws', ...task]);
  assert(!refreshed.result.files.includes(plan));
  assert(!refreshed.warnings.some((w) => w.startsWith('plan.md:')));
  fs.unlinkSync(plan);
  fs.symlinkSync(plan + '.absent', plan);
  assert(call(['refresh', '--ws', ...task]).warnings.some((w) => w.includes('repair the path')));
  assert.match(check(1), /plan.md: cannot read the existing entry/);
  fs.unlinkSync(plan);
  fs.mkdirSync(plan);
  assert(call(['refresh', '--ws', ...task]).warnings.some((w) => w.includes('expected a regular file')));
  assert.match(check(), /plan.md: expected a regular file/);
  assert(fs.statSync(plan).isDirectory());
  const missing = path.join(root, 'single', 'plan.md');
  fs.unlinkSync(missing);
  assert(call(['refresh', '--ws', 'single', '--dry-run']).result.files.includes(missing));
  assert(!fs.existsSync(missing));
  call(['refresh', '--ws', 'single']);
  assert(fs.existsSync(missing));
}
main().then(() => console.log('stage settings and migrations passed')).finally(() => fs.rmSync(root, { recursive: true, force: true })).catch((e) => { console.error(e); process.exitCode = 1; });
