'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const config = require('./config');
const W = require('./workspace');
const G = require('./generate');
const locks = require('./lock');

const DEFAULTS = require('./stage-defaults');
const scopes = ['global', 'project', 'task'];
const providers = ['claude', 'codex', 'custom'];
const fields = ['provider', 'agent', 'model', 'level'];
const validId = (v) => typeof v === 'string' && v.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(v);
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const reject = (msg) => { throw Object.assign(new Error(msg), { invalid: true }); };
const key = (provider, agent) => JSON.stringify([provider, agent]);
const stored = (v) => {
  if (v === undefined) return {};
  if (!record(v)) reject('Invalid stage settings: expected an object');
  for (const stage of Object.keys(DEFAULTS)) {
    if (!Object.hasOwn(v, stage)) continue;
    const row = v[stage];
    if (!record(row) || ('provider' in row && !providers.includes(row.provider))) reject('Invalid stage provider');
    for (const [provider, agent] of Object.entries(row.agents ?? {})) {
      if (!providers.includes(provider) || !(agent === null || validId(agent))) reject('Invalid stage agent');
    }
    if ('agents' in row && !record(row.agents)) reject('Invalid stage agents');
    if ('targets' in row && !record(row.targets)) reject('Invalid stage targets');
    for (const settings of Object.values(row.targets ?? {})) {
      if (!record(settings) || ('model' in settings && !validId(settings.model))) reject('Invalid stage model');
      if ('levels' in settings && (!record(settings.levels) || !Object.values(settings.levels).every((l) => l === null || validId(l)))) reject('Invalid stage level');
    }
  }
  return v;
};

function resolve(layers, stage, currentProvider, currentAgent = null, forTarget = null) {
  const rows = layers.map(({ scope, settings }) => ({ scope, row: settings[stage] ?? {} }));
  const source = {};
  const local = {};
  function pick(field, getter, fallback) {
    for (const { row, scope } of rows) {
      const value = getter(row);
      if (value === undefined) continue;
      source[field] = scope;
      if (scope === layers[0].scope) local[field] = value;
      return value;
    }
    source[field] = 'builtin';
    return fallback;
  }
  const selectedProvider = pick('provider', (r) => r.provider, currentProvider);
  const provider = forTarget?.provider ?? selectedProvider;
  const selectedAgent = pick('agent', (r) => r.agents?.[provider], provider === currentProvider ? currentAgent : null);
  const agent = forTarget && 'agent' in forTarget ? forTarget.agent : selectedAgent;
  const target = key(provider, agent);
  const family = agent === null && provider ? DEFAULTS[stage][provider] : null;
  const model = pick('model', (r) => r.targets?.[target]?.model, family ?? null);
  const modelKey = JSON.stringify(model);
  const level = pick('level', (r) => r.targets?.[target]?.levels?.[modelKey], null);
  return { local, effective: { provider, agent, model, level }, source, needsModel: model === null };
}

function apply(layers, stage, flags, current) {
  const row = layers[0].settings[stage] ??= {};
  const inherit = flags['--inherit'];
  const provider = flags['--provider'];
  const forProvider = flags['--for-provider'];
  const agent = flags['--agent'];
  if (inherit === 'provider') delete row.provider;
  if (provider) row.provider = provider;
  const selected = resolve(layers, stage, current).effective;
  const targetProvider = forProvider ?? selected.provider;
  if (!targetProvider && (agent || flags['--model'] || flags['--level'] || (inherit && inherit !== 'provider'))) reject('Specify --provider or --for-provider');
  const agents = row.agents ??= {};
  if (inherit === 'agent') delete agents[targetProvider];
  if (agent && !forProvider) agents[targetProvider] = agent === targetProvider ? null : agent;
  const target = { provider: targetProvider };
  if (agent && forProvider) target.agent = agent === forProvider ? null : agent;
  const selectedAgent = resolve(layers, stage, current, null, target).effective.agent;
  const settingsKey = key(targetProvider, selectedAgent);
  const targets = row.targets ??= {};
  const settings = targets[settingsKey] ??= {};
  if (inherit === 'model') delete settings.model;
  if (flags['--model']) settings.model = flags['--model'];
  const model = resolve(layers, stage, current, null, target).effective.model;
  if (flags['--level'] && model === null) reject('Select a model before setting its level');
  const levels = settings.levels ??= {};
  if (inherit === 'level') delete levels[JSON.stringify(model)];
  if (flags['--level']) levels[JSON.stringify(model)] = flags['--level'] === 'agent' ? null : flags['--level'];
  if (!Object.keys(levels).length) delete settings.levels;
  if (!Object.keys(settings).length) delete targets[settingsKey];
  if (!Object.keys(targets).length) delete row.targets;
  if (!Object.keys(agents).length) delete row.agents;
  if (!Object.keys(row).length) delete layers[0].settings[stage];
}

// The shell sees only base64. JSON strings (including quotes, $, and backticks) never become syntax.
function globalSettings(raw) {
  if (!raw) return {};
  try { return stored(JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))); }
  catch (e) { reject('Invalid WSG_STAGE_SETTINGS: ' + e.message); }
}
function saveGlobal(file, settings) {
  const st = G.lstat(file);
  if (st) fs.accessSync(file, fs.constants.W_OK);
  const old = st ? fs.readFileSync(file, 'utf8') : '';
  const encoded = Buffer.from(JSON.stringify(settings)).toString('base64');
  const line = "WSG_STAGE_SETTINGS='" + encoded + "' # managed by wsg stage\n";
  // A shell config may return before EOF. Keep the managed assignment first, after its shebang.
  const header = old.match(/^#![^\n]*(?:\n|$)/)?.[0] ?? '';
  const body = old.slice(header.length).replace(/^WSG_STAGE_SETTINGS='[A-Za-z0-9+/=]*' # managed by wsg stage\r?\n/, '');
  const next = header + (header && !header.endsWith('\n') ? '\n' : '') + line + body;
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.stage-' + randomUUID());
  fs.writeFileSync(tmp, next, { mode: 0o600, flag: 'wx' });
  try {
    // A later manual assignment or unset can shadow ours. Refuse before replacing the original.
    if (config.readConfig(tmp).WSG_STAGE_SETTINGS !== encoded) reject('The shell configuration overrides WSG_STAGE_SETTINGS');
    fs.chmodSync(tmp, st ? st.mode & 0o7777 : 0o600);
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

// Retry contention briefly, re-reading the winning writer's file after acquiring the lock.
async function waitForLock(take) {
  const until = Date.now() + 3000;
  for (;;) {
    try { return take(); }
    catch (e) {
      if (!e.busy || Date.now() >= until) throw e;
      await new Promise((done) => setTimeout(done, 30));
    }
  }
}

async function run(verb, ws, cfg, f) {
  const scope = f['--scope'];
  if (scope !== undefined && !scopes.includes(scope)) reject('Expected --scope global, project or task');
  for (const name of ['--provider', '--for-provider']) {
    if (name in f && !providers.includes(f[name])) reject('Unknown ' + name + ': ' + f[name]);
  }
  for (const name of ['--agent', '--for-agent', '--model', '--level']) if (name in f && !validId(f[name])) reject('Invalid ' + name);
  if ('--for-agent' in f && !f['--for-provider']) reject('--for-agent requires --for-provider');
  const stage = f['--stage'];
  if (verb === 'set') {
    if (!scope || !Object.hasOwn(DEFAULTS, stage)) reject('Specify --scope and a valid --stage');
    if ('--provider' in f && '--for-provider' in f) reject('Use only one of --provider and --for-provider');
    if ('--for-provider' in f && !('--model' in f || '--level' in f || ['model', 'level'].includes(f['--inherit']))) {
      reject('--for-provider requires a model or level to set or inherit');
    }
    if ('--for-provider' in f && ['provider', 'agent'].includes(f['--inherit'])) reject('--for-provider cannot change the stage provider or agent');
    if (!['--provider', '--agent', '--model', '--level', '--inherit'].some((k) => k in f)) reject('No fields to change');
    if ('--inherit' in f && (!fields.includes(f['--inherit']) || ('--' + f['--inherit']) in f)) reject('Invalid or conflicting --inherit field');
  }
  const state = ws ? W.readState(ws) : null;
  const activeScope = scope ?? (state ? state.kind === 'epic' ? 'project' : 'task' : 'global');
  const task = state?.kind === 'task' ? ws : null;
  const project = state?.kind === 'epic' ? ws : task && W.epicOf(task, state);
  const dir = activeScope === 'task' ? task : project;
  if (activeScope !== 'global' && !dir) reject('No workspace for scope ' + activeScope);
  let file = path.resolve(cfg.configFile);
  if (G.lstat(file)) file = fs.realpathSync(file);
  let release;
  try {
    if (verb === 'set') {
      if (activeScope === 'global') {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        release = await waitForLock(() => locks.acquireFile(file + '.stage.lock', { signals: false }));
      } else release = await waitForLock(() => locks.acquire(dir, { signals: false }));
    }
    const layers = [];
    const add = (scope, state) => layers.push({ scope, state, settings: stored(state.stageSettings) });
    if (activeScope === 'task') add('task', W.readState(task));
    if (activeScope !== 'global' && project) {
      const parent = W.epicState(project);
      if (task && state.epic?.slug !== parent.slug) reject('Task project does not match its parent workspace');
      add('project', parent);
    }
    const globalRaw = verb === 'set' && activeScope === 'global' && fs.existsSync(file)
      ? config.readConfig(file).WSG_STAGE_SETTINGS : cfg.WSG_STAGE_SETTINGS;
    layers.push({ scope: 'global', settings: globalSettings(globalRaw) });
    const current = verb === 'get' && f['--provider'] || (providers.includes(cfg.WSG_AGENT) ? cfg.WSG_AGENT : null);
    if (verb === 'set') {
      const local = layers[0];
      if (local.state && W.isArchived(local.state)) reject('Archived workspace is read-only');
      apply(layers, stage, f, current);
      if (activeScope === 'global') saveGlobal(file, local.settings);
      else {
        local.state.stageSettings = local.settings;
        G.writeOwned(dir, W.STATE_FILE, W.stateJson(local.state));
      }
    }
    const currentAgent = verb === 'get' && f['--agent'] && f['--agent'] !== current ? f['--agent'] : null;
    const stages = {};
    for (const name of Object.keys(DEFAULTS)) {
      const row = resolve(layers, name, current, currentAgent);
      if (verb === 'get' && f['--for-provider']) {
        const target = { provider: f['--for-provider'] };
        if (f['--for-agent']) target.agent = f['--for-agent'] === target.provider ? null : f['--for-agent'];
        const preview = resolve(layers, name, current, currentAgent, target);
        row.preview = {
          agent: preview.effective.agent, model: preview.effective.model, level: preview.effective.level,
          modelSource: preview.source.model, levelSource: preview.source.level,
        };
      }
      stages[name] = row;
    }
    return { scope: activeScope, stages };
  } finally { release?.(); }
}

module.exports = { DEFAULTS, run, resolve };
