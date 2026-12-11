'use strict';

// An epic's MCP servers for Claude Code (wsg 0.7): the `mcp` key of an epic's state, its render into
// <epic>/.mcp.json and into enabledMcpjsonServers / deniedMcpServers of each workspace's
// .claude/settings.json, the snapshot (mcpRendered) that lets a removal take out exactly wsg's
// entries. Each command runs in a child process with its own HOME, CLAUDE_CONFIG_DIR and WS_ROOT;
// nothing here needs the network or a real agent, and no real user config is ever read.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const W = require(path.join(ROOT, 'lib', 'workspace.js'));
const M = require(path.join(ROOT, 'lib', 'mcp.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-mcp-')));
const home = path.join(tmp, 'home');
const claudeDir = path.join(tmp, 'claude-config');
const codexHome = path.join(tmp, 'codex-home');
fs.mkdirSync(home);
fs.mkdirSync(claudeDir);
fs.mkdirSync(codexHome);
const ENV = {
  PATH: process.env.PATH,
  HOME: home,
  WSG_LANG: 'en',
  WSG_CONFIG: path.join(tmp, 'no-config'),
  CLAUDE_CONFIG_DIR: claudeDir,
  CODEX_HOME: codexHome,
  WSG_NO_LAUNCH: '1',
};
const wsg = (args, { cwd = tmp, env = {}, input = '' } = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', input, env: { ...ENV, ...env }, maxBuffer: 1 << 26 });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};
const jsonOf = (r) => { try { return JSON.parse(r.out); } catch { return null; } };

let failed = 0;
let passed = 0;
let skipped = 0;
// A block that can't run here (as root, a checkout without the tags, a file system without copy-on-write): said, and counted in the last line.
const skip = (why) => { skipped++; console.log(`  skip  ${why}`); };
const it = (name, fn) => {
  try { fn(); passed++; console.log(`  ok    ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
};
let finished = false;
process.on('exit', () => {
  if (!finished) { console.log('\nFAIL  the suite stopped before the end'); process.exitCode = 1; }
});

const read = (p) => fs.readFileSync(p, 'utf8');
const readJson = (p) => JSON.parse(read(p));
const exists = (p) => fs.existsSync(p);
const stateFile = (ws) => path.join(ws, '.claude', 'wsg.json');
const settingsFile = (ws) => path.join(ws, '.claude', 'settings.json');
const stateOf = (ws) => readJson(stateFile(ws));
const settingsOf = (ws) => readJson(settingsFile(ws));
const setJson = (p, fn) => fs.writeFileSync(p, `${JSON.stringify(fn(readJson(p)), null, 2)}\n`);
const setState = (ws, fn) => setJson(stateFile(ws), fn);
// A file made read-only stops a write only for a user other than root: those rollback tests skip then.
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
// A root of its own with an epic in it: { root, env, ep }.
function epicRoot(name, slug = 'shop') {
  const root = path.join(tmp, name);
  const env = { WS_ROOT: root };
  const r = wsg(['new', slug, '--kind', 'epic', '--no-launch'], { env });
  if (r.code !== 0) throw new Error(r.all);
  return { root, env, ep: path.join(root, slug) };
}
const newTask = (env, slug, epic = 'shop') => {
  const r = wsg(['new', slug, '--epic', epic, '--no-launch'], { env });
  if (r.code !== 0) throw new Error(r.all);
};

const STDIO = { name: 'shopdb', transport: 'stdio', command: 'npx', args: ['-y', 'shop-db-mcp', '--readonly'], env: [{ name: 'SHOP_DB_TOKEN' }, { name: 'SHOP_REGION', value: 'eu' }], agents: ['claude'] };
const HTTP = { name: 'tracker', transport: 'http', url: 'https://mcp.example.com/acme', bearerEnv: 'ACME_TRACKER_TOKEN', agents: ['claude'] };
const MCP = { servers: [STDIO, HTTP], disabled: { claude: ['github', 'plugin:acme:docs'] } };

(async () => {
  console.log('\nthe mcp key of an epic\'s state');
  {
    const base = { version: 3, kind: 'epic', slug: 'shop', title: 'Shop', sources: [] };
    const problem = (mcp, extra = {}) => W.stateProblem({ ...base, ...extra, ...(mcp === undefined ? {} : { mcp }) });
    it('no mcp: fine, as before', () => assert.strictEqual(problem(undefined), ''));
    it('servers of both transports and disabled names, a plugin\'s among them: fine', () => assert.strictEqual(problem(MCP), ''));
    it('an http server without a token variable: fine', () => assert.strictEqual(problem({ servers: [{ ...HTTP, bearerEnv: null }], disabled: { claude: [] } }), ''));
    it('only an epic has it', () => {
      assert.match(W.stateProblem({ version: 2, kind: 'task', slug: 'x', sources: [], mcp: MCP }), /"mcp" belongs only to an epic/);
    });
    const bad = [
      ['not an object', [], /"mcp" must be \{ servers, disabled \}/],
      ['no disabled', { servers: [] }, /"mcp" must be/],
      ['an unknown transport', { ...MCP, servers: [{ ...HTTP, transport: 'sse' }] }, /"transport" must be one of stdio, http/],
      ['a missing key', { ...MCP, servers: [(({ env, ...x }) => x)(STDIO)] }, /a stdio server has exactly name, transport, command, args, env, agents/],
      ['a name with a colon', { ...MCP, servers: [{ ...STDIO, name: 'plugin:x:y' }] }, /"name" must be letters, digits/],
      ['the same name twice, in another case', { ...MCP, servers: [STDIO, { ...HTTP, name: 'ShopDB' }] }, /the name is used twice/],
      ['an unknown agent', { ...MCP, servers: [{ ...STDIO, agents: ['cursor'] }] }, /"agents" must be a list of claude, codex/],
      ['no agent', { ...MCP, servers: [{ ...STDIO, agents: [] }] }, /"agents"/],
      ['an env entry with another key', { ...MCP, servers: [{ ...STDIO, env: [{ name: 'A', secret: 'x' }] }] }, /each "env" entry is \{ name \} or \{ name, value \}/],
      ['an env name that is no variable\'s', { ...MCP, servers: [{ ...STDIO, env: [{ name: 'A-B' }] }] }, /each "env" entry/],
      ['a variable twice', { ...MCP, servers: [{ ...STDIO, env: [{ name: 'A' }, { name: 'A', value: '1' }] }] }, /listed twice/],
      ['an argument of two lines', { ...MCP, servers: [{ ...STDIO, args: ['a\nb'] }] }, /"args" must be a list of one-line texts/],
      ['a URL that is no http one', { ...MCP, servers: [{ ...HTTP, url: 'file:///x' }] }, /"url" must be an http or https URL/],
      ['a bearer variable that is no name', { ...MCP, servers: [{ ...HTTP, bearerEnv: 'x y' }] }, /"bearerEnv"/],
      ['disabled for an unknown agent', { ...MCP, disabled: { cursor: [] } }, /"mcp.disabled" must be/],
      ['a disabled name twice', { ...MCP, disabled: { claude: ['a', 'a'] } }, /each once/],
    ];
    for (const [name, mcp, re] of bad) it(`refused: ${name}`, () => assert.match(problem(mcp), re));
    it('mcpRendered: an epic\'s has mcpJson, a task\'s has not', () => {
      assert.strictEqual(problem(undefined, { mcpRendered: { mcpJson: ['a'], enabled: ['a'], denied: [] } }), '');
      assert.match(W.stateProblem({ version: 2, kind: 'task', slug: 'x', sources: [], mcpRendered: { mcpJson: [], enabled: [], denied: [] } }), /"mcpRendered" must be \{ enabled, denied \}/);
    });
    it('RESERVED has .mcp.json', () => assert.ok(W.RESERVED.includes('.mcp.json')));
  }

  console.log('\nthe render: .mcp.json and the settings of the epic');
  {
    const { env, ep } = epicRoot('render-root');
    newTask(env, 'cart');
    const task = path.join(ep, 'cart');
    it('a new epic and its task have no MCP keys and no .mcp.json', () => {
      assert.ok(!exists(path.join(ep, '.mcp.json')));
      for (const ws of [ep, task]) {
        const s = settingsOf(ws);
        assert.ok(!('enabledMcpjsonServers' in s) && !('deniedMcpServers' in s));
        assert.ok(!('mcpRendered' in stateOf(ws)));
      }
    });
    // The owner's own: a server and a key in .mcp.json, entries and keys in settings.json.
    fs.writeFileSync(path.join(ep, '.mcp.json'), `${JSON.stringify({ mcpServers: { notes: { command: 'notes-mcp' } }, other: 1 }, null, 2)}\n`);
    setJson(settingsFile(ep), (s) => ({ ...s, enabledMcpjsonServers: ['notes'], deniedMcpServers: [{ serverName: 'slack' }, { serverUrl: 'https://*.example.org/*' }], model: 'x' }));
    setState(ep, (s) => ({ ...s, mcp: MCP }));
    const dry = jsonOf(wsg(['refresh', '--dry-run', '--ws', ep], { env }));
    it('a dry run of the epic lists .mcp.json, the settings, the state and the Codex config, settingsChanged', () => {
      assert.deepStrictEqual([...dry.files].sort(), ['.claude/settings.json', '.claude/wsg.json', '.codex/config.toml', '.mcp.json']);
      assert.strictEqual(dry.settingsChanged, true);
    });
    const r = wsg(['refresh', '--ws', ep], { env });
    const mcpJson = readJson(path.join(ep, '.mcp.json'));
    it('.mcp.json gets the epic\'s servers, secrets by reference, after the owner\'s', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(Object.keys(mcpJson.mcpServers), ['notes', 'shopdb', 'tracker']);
      assert.deepStrictEqual(mcpJson.mcpServers.shopdb, { type: 'stdio', command: 'npx', args: ['-y', 'shop-db-mcp', '--readonly'], env: { SHOP_DB_TOKEN: '${SHOP_DB_TOKEN}', SHOP_REGION: 'eu' } });
      assert.deepStrictEqual(mcpJson.mcpServers.tracker, { type: 'http', url: 'https://mcp.example.com/acme', headers: { Authorization: 'Bearer ${ACME_TRACKER_TOKEN}' } });
    });
    it('the owner\'s server and key in .mcp.json stay as they were', () => {
      assert.deepStrictEqual(mcpJson.mcpServers.notes, { command: 'notes-mcp' });
      assert.strictEqual(mcpJson.other, 1);
    });
    const s1 = settingsOf(ep);
    it('settings.json: the epic\'s servers enabled, the globals denied, the owner\'s entries and keys kept after them', () => {
      assert.deepStrictEqual(s1.enabledMcpjsonServers, ['shopdb', 'tracker', 'notes']);
      assert.deepStrictEqual(s1.deniedMcpServers, [{ serverName: 'github' }, { serverName: 'plugin:acme:docs' }, { serverName: 'slack' }, { serverUrl: 'https://*.example.org/*' }]);
      assert.strictEqual(s1.model, 'x');
      assert.ok(Array.isArray(s1.permissions.allow));
    });
    it('the state records exactly what wsg put there', () => {
      assert.deepStrictEqual(stateOf(ep).mcpRendered, { mcpJson: ['shopdb', 'tracker'], enabled: ['shopdb', 'tracker'], denied: ['github', 'plugin:acme:docs'] });
    });
    it('a second refresh changes nothing', () => {
      const d = jsonOf(wsg(['refresh', '--dry-run', '--ws', ep], { env }));
      assert.deepStrictEqual(d.files, []);
      assert.strictEqual(d.settingsChanged, false);
    });
    it('the epic\'s own refresh does not write into its task', () => assert.ok(!('enabledMcpjsonServers' in settingsOf(task))));
    const rt = wsg(['refresh', '--ws', task], { env });
    it('the task\'s refresh: the same names enabled and denied, no .mcp.json of its own', () => {
      assert.strictEqual(rt.code, 0, rt.all);
      const s = settingsOf(task);
      assert.deepStrictEqual(s.enabledMcpjsonServers, ['shopdb', 'tracker']);
      assert.deepStrictEqual(s.deniedMcpServers, [{ serverName: 'github' }, { serverName: 'plugin:acme:docs' }]);
      assert.ok(!exists(path.join(task, '.mcp.json')));
      assert.deepStrictEqual(stateOf(task).mcpRendered, { enabled: ['shopdb', 'tracker'], denied: ['github', 'plugin:acme:docs'] });
    });
    newTask(env, 'checkout');
    const fresh = path.join(ep, 'checkout');
    it('a task made after the servers were added gets them at wsg new --epic', () => {
      const s = settingsOf(fresh);
      assert.deepStrictEqual(s.enabledMcpjsonServers, ['shopdb', 'tracker']);
      assert.deepStrictEqual(s.deniedMcpServers, [{ serverName: 'github' }, { serverName: 'plugin:acme:docs' }]);
      assert.deepStrictEqual(jsonOf(wsg(['refresh', '--dry-run', '--ws', fresh], { env })).files, []);
    });

    // An owner's entry with a wsg name, added to the task by hand: it stays the owner's.
    setJson(settingsFile(task), (s) => ({ ...s, enabledMcpjsonServers: [...s.enabledMcpjsonServers, 'own'], deniedMcpServers: [...s.deniedMcpServers, { serverName: 'jira' }] }));
    // The http server and one denied name go.
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO], disabled: { claude: ['github'] } } }));
    wsg(['refresh', '--ws', ep], { env });
    wsg(['refresh', '--ws', task], { env });
    it('a removal takes out only wsg\'s entries in .mcp.json', () => {
      const j = readJson(path.join(ep, '.mcp.json'));
      assert.deepStrictEqual(Object.keys(j.mcpServers), ['notes', 'shopdb']);
      assert.strictEqual(j.other, 1);
    });
    it('and in settings.json, of the epic and of the task', () => {
      assert.deepStrictEqual(settingsOf(ep).enabledMcpjsonServers, ['shopdb', 'notes']);
      assert.deepStrictEqual(settingsOf(ep).deniedMcpServers, [{ serverName: 'github' }, { serverName: 'slack' }, { serverUrl: 'https://*.example.org/*' }]);
      assert.deepStrictEqual(settingsOf(task).enabledMcpjsonServers, ['shopdb', 'own']);
      assert.deepStrictEqual(settingsOf(task).deniedMcpServers, [{ serverName: 'github' }, { serverName: 'jira' }]);
    });
    // Everything goes.
    setState(ep, (s) => { const { mcp, ...rest } = s; return rest; });
    wsg(['refresh', '--ws', ep], { env });
    wsg(['refresh', '--ws', task], { env });
    it('with no server left the owner\'s .mcp.json keeps only its own', () => {
      assert.deepStrictEqual(readJson(path.join(ep, '.mcp.json')), { mcpServers: { notes: { command: 'notes-mcp' } }, other: 1 });
    });
    it('the owner\'s entries stay, wsg\'s go, and so does the snapshot', () => {
      assert.deepStrictEqual(settingsOf(ep).enabledMcpjsonServers, ['notes']);
      assert.deepStrictEqual(settingsOf(task).enabledMcpjsonServers, ['own']);
      assert.deepStrictEqual(settingsOf(task).deniedMcpServers, [{ serverName: 'jira' }]);
      assert.ok(!('mcpRendered' in stateOf(ep)) && !('mcpRendered' in stateOf(task)));
    });
  }

  console.log('\nthe render: files wsg made, names the owner has, an epic that can\'t be read');
  {
    const { env, ep } = epicRoot('own-root');
    newTask(env, 'cart');
    const task = path.join(ep, 'cart');
    const before = read(settingsFile(task));
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO], disabled: { claude: [] } } }));
    wsg(['refresh', '--ws', ep], { env });
    wsg(['refresh', '--ws', task], { env });
    it('a .mcp.json wsg made holds only mcpServers', () => assert.deepStrictEqual(Object.keys(readJson(path.join(ep, '.mcp.json'))), ['mcpServers']));
    setState(ep, (s) => { const { mcp, ...rest } = s; return rest; });
    wsg(['refresh', '--ws', ep], { env });
    wsg(['refresh', '--ws', task], { env });
    it('its last server gone, the file goes', () => assert.ok(!exists(path.join(ep, '.mcp.json'))));
    it('and the task\'s settings.json is as it was made, byte for byte', () => assert.strictEqual(read(settingsFile(task)), before));

    // A server of the owner's by the epic's name: never overwritten.
    fs.writeFileSync(path.join(ep, '.mcp.json'), `${JSON.stringify({ mcpServers: { shopdb: { command: 'mine' } } })}\n`);
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO], disabled: { claude: [] } } }));
    const r = wsg(['refresh', '--ws', ep], { env });
    it('a server of the owner\'s in .mcp.json by the epic\'s name: refresh refuses, nothing written', () => {
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.err, /has a server shopdb that wsg did not put there/);
      assert.deepStrictEqual(readJson(path.join(ep, '.mcp.json')), { mcpServers: { shopdb: { command: 'mine' } } });
    });
    fs.writeFileSync(path.join(ep, '.mcp.json'), '{ broken');
    it('a .mcp.json that is no JSON: refused, not overwritten', () => {
      const x = wsg(['refresh', '--ws', ep], { env });
      assert.strictEqual(x.code, 2, x.all);
      assert.match(x.err, /\.mcp\.json can't be read/);
      assert.strictEqual(read(path.join(ep, '.mcp.json')), '{ broken');
    });
    fs.rmSync(path.join(ep, '.mcp.json'));
    // A name the owner enabled in the epic before wsg did: the owner's, kept after a removal.
    setJson(settingsFile(ep), (s) => ({ ...s, enabledMcpjsonServers: ['shopdb'] }));
    wsg(['refresh', '--ws', ep], { env });
    it('a name the owner listed already is not taken as wsg\'s', () => {
      assert.deepStrictEqual(settingsOf(ep).enabledMcpjsonServers, ['shopdb']);
      assert.deepStrictEqual(stateOf(ep).mcpRendered.enabled, []);
    });
    setState(ep, (s) => { const { mcp, ...rest } = s; return rest; });
    wsg(['refresh', '--ws', ep], { env });
    it('and stays when the server goes', () => assert.deepStrictEqual(settingsOf(ep).enabledMcpjsonServers, ['shopdb']));
    // A list that is no list, while wsg has something to render there.
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO], disabled: { claude: [] } } }));
    setJson(settingsFile(ep), (s) => ({ ...s, enabledMcpjsonServers: 'shopdb' }));
    it('enabledMcpjsonServers that is no list: refused', () => {
      const x = wsg(['refresh', '--ws', ep], { env });
      assert.strictEqual(x.code, 2, x.all);
      assert.match(x.err, /"enabledMcpjsonServers" is not a list/);
    });
    setJson(settingsFile(ep), (s) => ({ ...s, enabledMcpjsonServers: [] }));
    wsg(['refresh', '--ws', ep], { env });
    wsg(['refresh', '--ws', task], { env });
    // The epic can't be read: the task keeps what it has.
    const had = read(settingsFile(task));
    const good = read(stateFile(ep));
    fs.writeFileSync(stateFile(ep), '{ broken');
    const x = wsg(['refresh', '--ws', task], { env });
    it('an epic that can\'t be read: the task keeps its MCP keys and its snapshot', () => {
      assert.strictEqual(x.code, 0, x.all);
      assert.strictEqual(read(settingsFile(task)), had);
      assert.deepStrictEqual(stateOf(task).mcpRendered, { enabled: ['shopdb'], denied: [] });
    });
    fs.writeFileSync(stateFile(ep), good);
  }

  console.log('\nwsg mcp add, list, remove: envelopes, fan-out');
  {
    const { env, ep } = epicRoot('cmd-root');
    for (const slug of ['cart', 'old', 'held']) newTask(env, slug);
    wsg(['close', 'shop/old'], { env });
    const lockFile = path.join(ep, 'held', '.claude', 'wsg.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    const SECRET = 's3cr3t-value-9f2';
    const LITERAL = 'eu-west-literal';
    const envS = { ...env, SHOP_DB_TOKEN: SECRET };
    fs.writeFileSync(path.join(claudeDir, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'gh', env: { GITHUB_TOKEN: SECRET } }, shopdb: { url: `https://x/?token=${SECRET}` } } }));
    const oldBefore = read(settingsFile(path.join(ep, 'old')));
    const heldBefore = read(settingsFile(path.join(ep, 'held')));
    const dry = wsg(['mcp', 'add', 'shopdb', '--env', `SHOP_DB_TOKEN,SHOP_REGION=${LITERAL}`, '--ws', 'shop', '--dry-run', '--json', '--', 'npx', '-y', 'shop-db-mcp'], { env: envS });
    const dj = jsonOf(dry);
    it('a dry run: the plan in the envelope, nothing written, the tasks listed', () => {
      assert.strictEqual(dry.code, 0, dry.all);
      assert.strictEqual(dj.command, 'mcp add');
      assert.strictEqual(dj.dryRun, true);
      assert.deepStrictEqual(dj.result.files.map((f) => path.relative(ep, f)).sort(), ['.claude/settings.json', '.claude/wsg.json', '.codex/config.toml', '.mcp.json']);
      assert.ok(!exists(path.join(ep, '.mcp.json')));
      assert.ok(!('mcp' in stateOf(ep)));
      assert.deepStrictEqual(dj.result.tasks.map((x) => [x.task, x.refreshed, x.code]), [['cart', false, null], ['held', false, null], ['old', false, 'done']]);
    });
    const add = wsg(['mcp', 'add', 'shopdb', '--env', `SHOP_DB_TOKEN,SHOP_REGION=${LITERAL}`, '--ws', 'shop', '--json', '--', 'npx', '-y', 'shop-db-mcp', '--json'], { env: envS });
    const aj = jsonOf(add);
    it('add: ok, the server with its variables by name, restartNeeded, settingsChanged', () => {
      assert.strictEqual(add.code, 0, add.all);
      assert.deepStrictEqual(aj.result.server, { name: 'shopdb', transport: 'stdio', command: 'npx', args: ['-y', 'shop-db-mcp', '--json'], url: null, env: ['SHOP_DB_TOKEN', 'SHOP_REGION'], bearerEnv: null, agents: ['claude', 'codex'] });
      assert.strictEqual(aj.result.restartNeeded, true);
      assert.strictEqual(aj.result.settingsChanged, true);
    });
    it('.mcp.json holds the secret by reference only; the literal is there, as given', () => {
      const text = read(path.join(ep, '.mcp.json'));
      assert.ok(!text.includes(SECRET));
      assert.deepStrictEqual(JSON.parse(text).mcpServers.shopdb.env, { SHOP_DB_TOKEN: '${SHOP_DB_TOKEN}', SHOP_REGION: LITERAL });
    });
    it('a flag after -- is the server\'s, not wsg\'s', () => assert.deepStrictEqual(stateOf(ep).mcp.servers[0].args, ['-y', 'shop-db-mcp', '--json']));
    it('a name the user-scope config has too: a warning', () => assert.ok(aj.warnings.some((w) => /user-scope Claude Code config has a server shopdb too/.test(w))));
    it('fan-out: the open task refreshed, the done one left, the busy one reported, the epic\'s change kept', () => {
      const by = Object.fromEntries(aj.result.tasks.map((x) => [x.task, x]));
      assert.deepStrictEqual([by.cart.refreshed, by.old.code, by.held.code], [true, 'done', 'busy']);
      assert.deepStrictEqual(settingsOf(path.join(ep, 'cart')).enabledMcpjsonServers, ['shopdb']);
      assert.strictEqual(read(settingsFile(path.join(ep, 'old'))), oldBefore);
      assert.strictEqual(read(settingsFile(path.join(ep, 'held'))), heldBefore);
      assert.deepStrictEqual(Object.keys(readJson(path.join(ep, '.mcp.json')).mcpServers), ['shopdb']);
    });
    const list = wsg(['mcp', 'list', '--ws', 'shop', '--json'], { env: envS });
    const lj = jsonOf(list);
    it('list: the servers, disabled, the user-scope names and transports', () => {
      assert.strictEqual(list.code, 0, list.all);
      assert.deepStrictEqual(Object.keys(lj.result), ['workspace', 'servers', 'disabled', 'global', 'missingEnv', 'codex']);
      assert.deepStrictEqual(lj.result.global, { claude: [{ name: 'github', transport: 'stdio' }, { name: 'shopdb', transport: 'http' }], codex: [] });
      assert.deepStrictEqual(lj.result.disabled, { claude: [], codex: [] });
      assert.deepStrictEqual(lj.result.codex, { home: codexHome, configFound: false });
      assert.deepStrictEqual(lj.result.missingEnv, []);
    });
    it('missingEnv: a variable this environment has no value for', () => {
      assert.deepStrictEqual(jsonOf(wsg(['mcp', 'list', '--ws', 'shop', '--json'], { env })).result.missingEnv, ['SHOP_DB_TOKEN']);
    });
    const dis = wsg(['mcp', 'disable', 'plugin:acme:docs', '--ws', 'shop', '--json'], { env: envS });
    const plain = wsg(['mcp', 'list', '--ws', 'shop'], { env: envS });
    const rem = wsg(['mcp', 'remove', 'shopdb', '--ws', 'shop', '--json'], { env: envS });
    it('envelopes and plain output never carry a value: neither the secret in the environment or the user config, nor a literal', () => {
      for (const r of [dry, add, list, dis, plain, rem]) {
        assert.ok(!r.all.includes(SECRET), r.all);
        assert.ok(!r.all.includes(LITERAL), r.all);
      }
    });
    it('disable: a plugin\'s server by plugin:<plugin>:<server>, denied in the epic and its tasks', () => {
      assert.strictEqual(dis.code, 0, dis.all);
      assert.deepStrictEqual(jsonOf(dis).result.disabled, { claude: ['plugin:acme:docs'], codex: [] });
      assert.ok(jsonOf(dis).warnings.some((w) => /Codex config has no server plugin:acme:docs: turned off for Claude Code only/.test(w)));
      assert.deepStrictEqual(settingsOf(path.join(ep, 'cart')).deniedMcpServers, [{ serverName: 'plugin:acme:docs' }]);
    });
    it('remove: gone from .mcp.json and the settings of the epic and its tasks', () => {
      assert.strictEqual(rem.code, 0, rem.all);
      assert.ok(!exists(path.join(ep, '.mcp.json')));
      assert.ok(!('enabledMcpjsonServers' in settingsOf(ep)));
      assert.ok(!('enabledMcpjsonServers' in settingsOf(path.join(ep, 'cart'))));
      assert.deepStrictEqual(stateOf(ep).mcp, { servers: [], disabled: { claude: ['plugin:acme:docs'] } });
      assert.ok(!exists(path.join(ep, '.codex', 'config.toml')));
      assert.ok(!exists(path.join(ep, 'cart', '.codex', 'config.toml')));
    });
    const en = wsg(['mcp', 'enable', 'plugin:acme:docs', '--ws', 'shop', '--json'], { env });
    it('enable: the name goes, and with it the mcp key and the snapshots', () => {
      assert.strictEqual(en.code, 0, en.all);
      assert.ok(!('mcp' in stateOf(ep)) && !('mcpRendered' in stateOf(ep)));
      assert.ok(!('deniedMcpServers' in settingsOf(path.join(ep, 'cart'))));
      assert.ok(!('mcpRendered' in stateOf(path.join(ep, 'cart'))));
    });
    fs.rmSync(lockFile);
    it('the busy task catches up at its next refresh', () => {
      const r = wsg(['refresh', '--ws', path.join(ep, 'held')], { env });
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(read(settingsFile(path.join(ep, 'held'))), heldBefore);
    });
    fs.rmSync(path.join(claudeDir, '.claude.json'));
  }

  console.log('\nwsg mcp: refusals');
  {
    const { env, ep } = epicRoot('refuse-root');
    newTask(env, 'cart');
    const snapshot = () => JSON.stringify([read(stateFile(ep)), read(settingsFile(ep)), read(settingsFile(path.join(ep, 'cart'))), exists(path.join(ep, '.mcp.json'))]);
    const before = snapshot();
    const refused = (args, re, code = 2) => {
      const r = wsg(args, { env });
      // --json before the server's command: after -- it would be the server's.
      const at = args.indexOf('--');
      const j = jsonOf(wsg(at < 0 ? [...args, '--json'] : [...args.slice(0, at), '--json', ...args.slice(at)], { env }));
      assert.strictEqual(r.code, code, r.all);
      assert.match(r.err, re);
      assert.strictEqual(j.ok, false);
      assert.strictEqual(j.error.code, 'invalid_input');
      assert.strictEqual(j.error.rollback, 'none');
      assert.strictEqual(snapshot(), before);
    };
    const cases = [
      ['--agent codex on disable of a name the Codex config lacks', ['mcp', 'disable', 'github', '--agent', 'codex', '--ws', 'shop'], /Codex config \(config\.toml in \$CODEX_HOME, else ~\/\.codex\) has no server github/],
      ['a renamed variable with --agent codex', ['mcp', 'add', 'x', '--env', 'A=${B}', '--agent', 'codex', '--ws', 'shop', '--', 'srv'], /A of x takes another variable's value .* --agent claude/],
      ['${...} in an argument with --agent codex', ['mcp', 'add', 'x', '--agent', 'codex', '--ws', 'shop', '--', 'srv', '--token', '${SHOP_T}'], /x has \$\{\.\.\.\} in its args: .* --agent claude/],
      ['${...} in the command with --agent codex', ['mcp', 'add', 'x', '--agent', 'codex', '--ws', 'shop', '--', '${HOME}/bin/srv'], /x has \$\{\.\.\.\} in its command/],
      ['${...} in the URL with --agent codex', ['mcp', 'add', 'x', '--url', 'https://h.example/mcp?token=${SHOP_T}', '--agent', 'codex', '--ws', 'shop'], /x has \$\{\.\.\.\} in its url/],
      ['an unknown agent', ['mcp', 'add', 'x', '--agent', 'cursor', '--ws', 'shop', '--', 'srv'], /unknown agent cursor/],
      ['a name with a space', ['mcp', 'add', 'my server', '--ws', 'shop', '--', 'srv'], /letters, digits, - and _/],
      ['a plugin-style name for the epic\'s own server', ['mcp', 'add', 'plugin:a:b', '--ws', 'shop', '--', 'srv'], /letters, digits, - and _/],
      ['a name of 65 characters', ['mcp', 'add', 'a'.repeat(65), '--ws', 'shop', '--', 'srv'], /at most 64/],
      ['a secret-looking literal', ['mcp', 'add', 'db', '--env', 'DB_PASSWORD=hunter2', '--ws', 'shop', '--', 'srv'], /DB_PASSWORD looks like a secret/],
      ['a secret-looking literal, a part of the name', ['mcp', 'add', 'db', '--env', 'X_API_KEY=1', '--ws', 'shop', '--', 'srv'], /X_API_KEY looks like a secret/],
      ['a variable name that is none', ['mcp', 'add', 'db', '--env', '1X', '--ws', 'shop', '--', 'srv'], /1X… is not a variable name/],
      ['a variable twice', ['mcp', 'add', 'db', '--env', 'A,A=1', '--ws', 'shop', '--', 'srv'], /given twice/],
      ['no command and no URL', ['mcp', 'add', 'db', '--ws', 'shop'], /how is db started/],
      ['a command and a URL', ['mcp', 'add', 'db', '--url', 'https://x', '--ws', 'shop', '--', 'srv'], /either a command after -- or --url/],
      ['--env with --url', ['mcp', 'add', 'db', '--url', 'https://x', '--env', 'A', '--ws', 'shop'], /--env is for a server started by a command/],
      ['--bearer-env with a command', ['mcp', 'add', 'db', '--bearer-env', 'T', '--ws', 'shop', '--', 'srv'], /--bearer-env is for an http server/],
      ['a URL that is no http one', ['mcp', 'add', 'db', '--url', 'ftp://x', '--ws', 'shop'], /only an http or https URL/],
      ['remove of a server the epic has not', ['mcp', 'remove', 'nope', '--ws', 'shop'], /the epic has no server nope/],
      ['no verb', ['mcp'], /wsg mcp needs one of add, remove, disable, enable, list/],
      ['an unknown verb', ['mcp', 'bogus'], /unknown command: mcp bogus/],
      ['add without a name', ['mcp', 'add', '--ws', 'shop'], /specify the server/],
      ['a task, not an epic', ['mcp', 'list', '--ws', path.join(ep, 'cart')], /is a task workspace: wsg mcp works on an epic/],
      ['list takes no --dry-run', ['mcp', 'list', '--dry-run', '--ws', 'shop'], /unknown argument: --dry-run/],
    ];
    for (const [name, args, re] of cases) it(`refused: ${name}`, () => refused(args, re));
    it('a secret name with a value by reference: taken for Claude Code only (Codex can\'t rename)', () => {
      const r = wsg(['mcp', 'add', 'db', '--env', 'DB_PASSWORD=${SHOP_PW}', '--agent', 'claude', '--ws', 'shop', '--dry-run', '--json', '--', 'srv'], { env });
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(jsonOf(r).result.server.agents, ['claude']);
    });
    it('without --agent, a server Codex can\'t take: added for Claude Code only, with a warning saying why', () => {
      const cases = [
        [['--env', 'A=${B}', '--', 'srv'], /A takes another variable's value/],
        [['--', 'srv', '--token', '${SHOP_T}'], /\$\{\.\.\.\} in its args/],
        [['--', '${HOME}/bin/srv'], /in its command/],
        [['--url', 'https://h.example/mcp?token=${SHOP_T}'], /in its url/],
      ];
      for (const [rest, re] of cases) {
        const at = rest.indexOf('--');
        const args = at < 0 ? ['mcp', 'add', 'x', ...rest, '--ws', 'shop', '--dry-run', '--json'] : ['mcp', 'add', 'x', ...rest.slice(0, at), '--ws', 'shop', '--dry-run', '--json', ...rest.slice(at)];
        const r = jsonOf(wsg(args, { env }));
        assert.strictEqual(r.ok, true, JSON.stringify(r.error));
        assert.deepStrictEqual(r.result.server.agents, ['claude']);
        const w = r.warnings.find((x) => /x is added for Claude Code only: /.test(x));
        assert.ok(w, r.warnings.join('\n'));
        assert.match(w, re);
      }
    });
    it('a variable forwarded as NAME=${NAME}: taken for both', () => {
      const r = wsg(['mcp', 'add', 'db', '--env', 'DB_PASSWORD=${DB_PASSWORD}', '--ws', 'shop', '--dry-run', '--json', '--', 'srv'], { env });
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(jsonOf(r).result.server.agents, ['claude', 'codex']);
    });
    it('a non-secret literal: taken', () => {
      const r = wsg(['mcp', 'add', 'db', '--env', 'MONKEY=1,AUTHOR=me', '--ws', 'shop', '--dry-run', '--json', '--', 'srv'], { env });
      assert.strictEqual(r.code, 0, r.all);
    });
    it('a secret-looking argument or URL query: a warning naming the flag, never the value', () => {
      const r = jsonOf(wsg(['mcp', 'add', 'db', '--agent', 'claude', '--ws', 'shop', '--dry-run', '--json', '--', 'srv', '--api-key', 'zz-value-1', '--x-token=zz-value-2', 'API_SECRET=zz-value-3', 'https://h/?access_token=zz-value-4', '--plain', '${OK_TOKEN}'], { env }));
      const ws = r.warnings.filter((w) => /may carry a secret/.test(w));
      assert.strictEqual(ws.length, 4, ws.join('\n'));
      assert.ok(ws.some((w) => /\(--api-key\)/.test(w)) && ws.some((w) => /\(--x-token\)/.test(w)));
      // The arguments themselves are in the result: what the owner typed (the contract says so).
      assert.doesNotMatch(r.warnings.join('\n'), /zz-value/);
      const u = jsonOf(wsg(['mcp', 'add', 'trk', '--url', 'https://h/mcp?apikey=zz-value-5', '--ws', 'shop', '--dry-run', '--json'], { env }));
      assert.ok(u.warnings.some((w) => /URL of trk may carry a secret/.test(w)));
      assert.ok(!u.warnings.join('\n').includes('zz-value'));
    });
    it('a secret name with text around a reference, or a default: refused', () => {
      for (const v of ['abc123${SHOP_X}', '${SHOP_X}abc', '${SHOP_X:-abc123}']) {
        const r = wsg(['mcp', 'add', 'db', '--env', `API_KEY=${v}`, '--ws', 'shop', '--dry-run', '--json', '--', 'srv'], { env });
        assert.strictEqual(r.code, 2, `${v}: ${r.all}`);
        assert.match(jsonOf(r).error.message, /API_KEY looks like a secret/);
      }
    });
    it('arguments: a value that is exactly ${VAR} is no warning; text around it is', () => {
      const quiet = jsonOf(wsg(['mcp', 'add', 'db', '--agent', 'claude', '--ws', 'shop', '--dry-run', '--json', '--', 'srv', '--api-key', '${SHOP_K}', '--token=${SHOP_T}', 'DB_PASSWORD=${SHOP_P}', 'https://h/?access_token=${SHOP_A}', 'Authorization: Bearer ${SHOP_B}'], { env }));
      assert.deepStrictEqual(quiet.warnings.filter((w) => /may carry a secret/.test(w)), []);
      const loud = jsonOf(wsg(['mcp', 'add', 'db', '--agent', 'claude', '--ws', 'shop', '--dry-run', '--json', '--', 'srv', '--token=abc123${SHOP_T}', '--api-key', 'x${SHOP_K}', 'Authorization: Bearer zz${SHOP_B}'], { env }));
      assert.strictEqual(loud.warnings.filter((w) => /may carry a secret/.test(w)).length, 3, loud.warnings.join('\n'));
      const url = jsonOf(wsg(['mcp', 'add', 'trk', '--url', 'https://h/mcp?token=${SHOP_T}', '--agent', 'claude', '--ws', 'shop', '--dry-run', '--json'], { env }));
      assert.ok(!url.warnings.some((w) => /may carry a secret/.test(w)));
    });
    it('a refused --url, --bearer-env or --env name: the message repeats no secret', () => {
      const cases = [
        ['--url', 'ftp://user:tok-secret-1@h.example/x?token=tok-secret-2', /ftp:\/\/h\.example/],
        ['--url', 'https://h.example/a b?token=tok-secret-3', /: https:\/\/h\.example$/],
        ['--bearer-env', 'Bearer tok-secret-4', /^Bea… is not a variable name/],
      ];
      for (const [flag, value, re] of cases) {
        const r = jsonOf(wsg(['mcp', 'add', 'trk', ...(flag === '--url' ? [] : ['--url', 'https://h.example/mcp']), flag, value, '--ws', 'shop', '--json'], { env }));
        assert.strictEqual(r.ok, false);
        assert.match(r.error.message, re);
        assert.doesNotMatch(JSON.stringify(r.error), /tok-secret/);
      }
      const e = jsonOf(wsg(['mcp', 'add', 'db', '--env', 'TOKEN:tok-secret-5', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(e.ok, false);
      assert.match(e.error.message, /TOK… is not a variable name/);
      assert.doesNotMatch(JSON.stringify(e), /tok-secret/);
    });
    it('the server\'s arguments after --, named like wsg\'s flags, stay the server\'s', () => {
      const args = ['tool', '--json', '--dry-run', '--ws', 'elsewhere', '--help', '--version'];
      const r = wsg(['mcp', 'add', 'flagged', '--ws', 'shop', '--', ...args], { env });
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(jsonOf(r), null);
      assert.match(r.out, /Added MCP server flagged/);
      const srv = stateOf(ep).mcp.servers.find((s) => s.name === 'flagged');
      assert.deepStrictEqual([srv.command, ...srv.args], args);
      assert.strictEqual(wsg(['mcp', 'remove', 'flagged', '--ws', 'shop'], { env }).code, 0);
    });
    // A server of the owner's in .mcp.json by the same name.
    fs.writeFileSync(path.join(ep, '.mcp.json'), `${JSON.stringify({ mcpServers: { db: { command: 'mine' } } })}\n`);
    it('a name the owner\'s .mcp.json has: refused, the file as it was', () => {
      const r = jsonOf(wsg(['mcp', 'add', 'db', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(r.ok, false);
      assert.match(r.error.message, /has a server db that wsg did not put there/);
      assert.deepStrictEqual(readJson(path.join(ep, '.mcp.json')), { mcpServers: { db: { command: 'mine' } } });
      assert.ok(!('mcp' in stateOf(ep)));
    });
    fs.rmSync(path.join(ep, '.mcp.json'));
    wsg(['mcp', 'add', 'db', '--ws', 'shop', '--', 'srv'], { env });
    it('the same name twice, in another case: refused', () => assert.match(wsg(['mcp', 'add', 'DB', '--ws', 'shop', '--', 'srv'], { env }).err, /has a server db already/));
    it('disable of the epic\'s own server: refused', () => assert.match(wsg(['mcp', 'disable', 'db', '--ws', 'shop'], { env }).err, /the epic's own server: it can't be turned off, only removed/));
    it('enable of a name that is not off: a warning, nothing changes', () => {
      const r = jsonOf(wsg(['mcp', 'enable', 'github', '--ws', 'shop', '--json'], { env }));
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.result.restartNeeded, false);
      assert.deepStrictEqual(r.result.files, []);
      assert.ok(r.warnings.some((w) => /not turned off/.test(w)));
    });
    it('disable of a name the user-scope config does not have: done, with a warning', () => {
      const r = jsonOf(wsg(['mcp', 'disable', 'github', '--ws', 'shop', '--json'], { env }));
      assert.strictEqual(r.ok, true);
      assert.ok(r.warnings.some((w) => /no server github/.test(w)));
    });
    it('a name that is turned off can\'t be the epic\'s own', () => assert.match(wsg(['mcp', 'add', 'github', '--ws', 'shop', '--', 'srv'], { env }).err, /a global server the epic turns off/));
    it('help: wsg help mcp, wsg mcp add --help', () => {
      for (const args of [['help', 'mcp'], ['mcp', '--help'], ['mcp', 'add', '--help'], ['help', 'mcp', 'list']]) {
        const r = wsg(args, { env });
        assert.strictEqual(r.code, 0, r.all);
        assert.match(r.out, /wsg mcp add <name>/);
      }
    });
  }

  console.log('\nwsg refresh --tasks, refresh --json');
  {
    const { env, ep } = epicRoot('refresh-root');
    for (const slug of ['cart', 'old']) newTask(env, slug);
    wsg(['close', 'shop/old'], { env });
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO], disabled: { claude: ['github'] } } }));
    const plainDry = wsg(['refresh', '--dry-run', '--ws', ep], { env });
    it('plain --dry-run stays what it was: no tasks key, relative files', () => {
      const j = JSON.parse(plainDry.out);
      assert.deepStrictEqual(Object.keys(j), ['workspace', 'files', 'settingsChanged', 'errors', 'warnings']);
      assert.ok(j.files.includes('.mcp.json'));
    });
    const dryTasks = JSON.parse(wsg(['refresh', '--tasks', '--dry-run', '--ws', ep], { env }).out);
    it('plain --dry-run --tasks lists the tasks, nothing written', () => {
      assert.deepStrictEqual(dryTasks.tasks.map((x) => [x.task, x.code]), [['cart', null], ['old', 'done']]);
      assert.ok(!exists(path.join(ep, '.mcp.json')));
    });
    const jd = jsonOf(wsg(['refresh', '--dry-run', '--json', '--ws', ep], { env }));
    it('--json --dry-run: an envelope, the files absolute, tasks null without --tasks', () => {
      assert.strictEqual(jd.ok, true);
      assert.strictEqual(jd.command, 'refresh');
      assert.strictEqual(jd.dryRun, true);
      assert.ok(jd.result.files.includes(path.join(ep, '.mcp.json')));
      assert.strictEqual(jd.result.tasks, null);
      assert.ok(!exists(path.join(ep, '.mcp.json')));
    });
    const plain = wsg(['refresh', '--tasks', '--ws', ep], { env });
    it('--tasks: the epic, then its open tasks; the done one left as it is', () => {
      assert.strictEqual(plain.code, 0, plain.all);
      assert.match(plain.out, /Tasks refreshed: cart/);
      assert.match(plain.out, /Done tasks left as they are: old/);
      assert.ok(exists(path.join(ep, '.mcp.json')));
      assert.deepStrictEqual(settingsOf(path.join(ep, 'cart')).enabledMcpjsonServers, ['shopdb']);
      assert.ok(!('enabledMcpjsonServers' in settingsOf(path.join(ep, 'old'))));
    });
    const j = jsonOf(wsg(['refresh', '--tasks', '--json', '--ws', ep], { env }));
    it('--tasks --json: nothing left to change, every task in the result', () => {
      assert.strictEqual(j.ok, true);
      assert.deepStrictEqual(j.result.files, []);
      assert.strictEqual(j.result.settingsChanged, false);
      assert.deepStrictEqual(j.result.tasks.map((x) => [x.task, x.refreshed, x.code]), [['cart', true, null], ['old', false, 'done']]);
    });
    it('--tasks outside an epic: refused', () => {
      const r = wsg(['refresh', '--tasks', '--ws', path.join(ep, 'cart')], { env });
      assert.strictEqual(r.code, 2, r.all);
      assert.match(r.err, /--tasks refreshes the tasks of an epic/);
      assert.strictEqual(jsonOf(wsg(['refresh', '--tasks', '--json', '--ws', path.join(ep, 'cart')], { env })).error.code, 'invalid_input');
    });
    it('--json, a refusal: the envelope, invalid_input', () => {
      fs.writeFileSync(path.join(ep, '.mcp.json'), '{ broken');
      const r = wsg(['refresh', '--json', '--dry-run', '--ws', ep], { env });
      assert.strictEqual(r.code, 2, r.all);
      assert.strictEqual(jsonOf(r).error.code, 'invalid_input');
      fs.rmSync(path.join(ep, '.mcp.json'));
      wsg(['refresh', '--ws', ep], { env });
    });
  }

  console.log('\nwsg check: the epic\'s MCP servers');
  {
    const { env, ep } = epicRoot('check-root');
    for (const slug of ['cart', 'pay']) newTask(env, slug);
    const items = (ws, extra = {}) => {
      const j = jsonOf(wsg(['check', ws, '--json'], { env: { ...env, ...extra } }));
      return j.result.sections.flatMap((x) => x.items.map((it) => `${it.level} ${it.text}`));
    };
    const has = (list, re) => list.some((l) => re.test(l));
    it('an epic and a task without servers: no MCP lines', () => {
      assert.ok(!has(items(ep), /MCP/));
      assert.ok(!has(items(path.join(ep, 'cart')), /MCP/));
    });
    wsg(['mcp', 'add', 'shopdb', '--env', 'SHOP_DB_TOKEN', '--ws', 'shop', '--', 'srv'], { env });
    wsg(['mcp', 'disable', 'github', '--ws', 'shop'], { env });
    const clean = items(ep, { SHOP_DB_TOKEN: 'x' });
    it('all in place: an ok line, the trust note, no warning about MCP', () => {
      assert.ok(has(clean, /^ok MCP: 1 server of the epic, 1 global turned off/), clean.join('\n'));
      assert.ok(has(clean, /^info in a terminal, the epic's MCP servers stay "Pending approval" in a task until its folder is trusted/));
      assert.ok(!has(clean, /^(warn|fail) .*MCP/), clean.join('\n'));
    });
    it('a variable not set in this environment: a warning naming it, never a value', () => {
      const l = items(ep);
      assert.ok(has(l, /^warn MCP: not set in this environment: SHOP_DB_TOKEN/));
    });
    it('the task: its settings enable the epic\'s servers, the trust note', () => {
      const l = items(path.join(ep, 'cart'), { SHOP_DB_TOKEN: 'x' });
      assert.ok(has(l, /^ok \.claude\/settings\.json enables the epic's MCP servers \(1\) and turns off 1 global/), l.join('\n'));
      assert.ok(has(l, /Pending approval/));
    });
    // A task left behind: its settings edited back by hand.
    setJson(settingsFile(path.join(ep, 'pay')), (s) => { const { enabledMcpjsonServers, ...rest } = s; return rest; });
    it('a stale task: named in the epic\'s check', () => assert.ok(has(items(ep, { SHOP_DB_TOKEN: 'x' }), /^warn tasks without the epic's MCP servers as they are now in their \.claude\/settings\.json: pay — run wsg refresh --tasks here/)));
    it('and in its own', () => assert.ok(has(items(path.join(ep, 'pay'), { SHOP_DB_TOKEN: 'x' }), /^warn \.claude\/settings\.json: enabledMcpjsonServers or deniedMcpServers is not what the epic's MCP servers say now/)));
    wsg(['refresh', '--tasks', '--ws', ep], { env });
    it('refresh --tasks clears it', () => assert.ok(!has(items(ep, { SHOP_DB_TOKEN: 'x' }), /^warn tasks without the epic's MCP/)));
    // .mcp.json lost the epic's entry.
    setJson(path.join(ep, '.mcp.json'), (j) => ({ mcpServers: {} }));
    it('.mcp.json missing a wsg entry: a warning naming it', () => assert.ok(has(items(ep, { SHOP_DB_TOKEN: 'x' }), /^warn \.mcp\.json has no entry for the epic's MCP server shopdb/)));
    setJson(path.join(ep, '.mcp.json'), (j) => ({ mcpServers: { shopdb: { command: 'edited' } } }));
    it('an entry edited by hand: a warning to refresh', () => assert.ok(has(items(ep, { SHOP_DB_TOKEN: 'x' }), /^warn \.mcp\.json is not the epic's MCP servers as they are now/)));
    wsg(['refresh', '--ws', ep], { env });
    // A user-scope server by the same name.
    fs.writeFileSync(path.join(claudeDir, '.claude.json'), JSON.stringify({ mcpServers: { shopdb: { command: 'other', env: { T: 'hidden-value-7' } } } }));
    const shadow = wsg(['check', ep], { env: { ...env, SHOP_DB_TOKEN: 'x' } });
    it('a server that takes the name of a user-scope one: a warning; nothing of that config is printed', () => {
      assert.match(shadow.all, /the epic's server shopdb takes the name of a server in your user-scope Claude Code config/);
      assert.ok(!shadow.all.includes('hidden-value-7'));
    });
    fs.rmSync(path.join(claudeDir, '.claude.json'));
    // The owner put a server by the epic's name into .mcp.json, and wsg's snapshot does not know it.
    setState(ep, (s) => ({ ...s, mcpRendered: { ...s.mcpRendered, mcpJson: [] } }));
    it('an owner\'s entry by the epic\'s server name: FAIL, refresh refuses', () => assert.ok(has(items(ep, { SHOP_DB_TOKEN: 'x' }), /^fail .*has a server shopdb that wsg did not put there/)));
  }

  console.log('\nwsg mcp: a failed write is rolled back');
  if (asRoot) skip('running as root: a read-only file does not stop a write');
  else {
    const { env, ep } = epicRoot('rollback-root');
    newTask(env, 'cart');
    const task = path.join(ep, 'cart');
    const snap = (dir) => {
      const out = {};
      const walk = (d) => {
        for (const e of fs.readdirSync(d).sort()) {
          const p = path.join(d, e);
          const rel = path.relative(dir, p);
          if (rel === path.join('.claude', 'wsg.lock')) continue;
          const st = fs.lstatSync(p);
          if (st.isDirectory()) { out[rel] = 'dir'; walk(p); } else out[rel] = st.isSymbolicLink() ? `-> ${fs.readlinkSync(p)}` : fs.readFileSync(p).toString('base64');
        }
      };
      walk(dir);
      return out;
    };
    const before = snap(ep);
    fs.chmodSync(settingsFile(ep), 0o444);
    const r = wsg(['mcp', 'add', 'shopdb', '--ws', 'shop', '--json', '--', 'srv'], { env });
    fs.chmodSync(settingsFile(ep), 0o644);
    const j = jsonOf(r);
    it('the epic\'s settings.json can\'t be written: step_failed, rolled back, the epic and its task as they were', () => {
      assert.strictEqual(r.code, 1, r.all);
      assert.strictEqual(j.error.code, 'step_failed');
      assert.strictEqual(j.error.rollback, 'done');
      assert.deepStrictEqual(snap(ep), before);
      assert.ok(!exists(path.join(ep, '.codex')), 'the .codex directory the run made is gone');
    });
    const taskBefore = snap(task);
    fs.chmodSync(settingsFile(task), 0o444);
    const r2 = wsg(['mcp', 'add', 'shopdb', '--ws', 'shop', '--json', '--', 'srv'], { env });
    fs.chmodSync(settingsFile(task), 0o644);
    const j2 = jsonOf(r2);
    it('a task\'s settings.json can\'t be written: the epic\'s change kept, the task reported failed and as it was', () => {
      assert.strictEqual(r2.code, 0, r2.all);
      assert.deepStrictEqual(j2.result.tasks.map((x) => [x.task, x.refreshed, x.code]), [['cart', false, 'failed']]);
      assert.deepStrictEqual(Object.keys(readJson(path.join(ep, '.mcp.json')).mcpServers), ['shopdb']);
      assert.deepStrictEqual(snap(task), taskBefore);
    });
  }

  console.log('\nan owner\'s own .mcp.json in an epic without wsg\'s servers');
  {
    const { env, ep } = epicRoot('owner-json-root');
    const file = path.join(ep, '.mcp.json');
    const commented = '// the owner\'s notes\n{ "mcpServers": { "notes": { "command": "notes-mcp" } } }\n';
    fs.writeFileSync(file, commented);
    const r = wsg(['refresh', '--ws', ep], { env });
    it('one with comments, which is no JSON: refresh ok, the file untouched', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(read(file), commented);
      assert.ok(!('mcpRendered' in stateOf(ep)));
    });
    fs.rmSync(file);
    const target = path.join(tmp, 'shared-mcp.json');
    fs.writeFileSync(target, commented);
    fs.symlinkSync(target, file);
    const r2 = wsg(['refresh', '--ws', ep], { env });
    it('a symlink: refresh ok, the link and its target untouched', () => {
      assert.strictEqual(r2.code, 0, r2.all);
      assert.strictEqual(fs.readlinkSync(file), target);
      assert.strictEqual(read(target), commented);
    });
    it('a dry run says nothing would change', () => assert.deepStrictEqual(jsonOf(wsg(['refresh', '--dry-run', '--ws', ep], { env })).files, []));
  }

  console.log('\nwsg check after the last server went while a task was busy; a reopened task');
  {
    const { env, ep } = epicRoot('late-root');
    for (const slug of ['cart', 'held', 'old']) newTask(env, slug);
    wsg(['close', 'shop/old'], { env });
    wsg(['mcp', 'add', 'shopdb', '--ws', 'shop', '--', 'srv'], { env });
    const lockFile = path.join(ep, 'held', '.claude', 'wsg.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    wsg(['mcp', 'remove', 'shopdb', '--ws', 'shop'], { env });
    fs.rmSync(lockFile);
    const items = (ws) => jsonOf(wsg(['check', ws, '--json'], { env })).result.sections.flatMap((x) => x.items.map((it) => `${it.level} ${it.text}`));
    it('the epic has no servers and no snapshot left, the busy task still has wsg\'s entries', () => {
      assert.ok(!('mcp' in stateOf(ep)) && !('mcpRendered' in stateOf(ep)));
      assert.deepStrictEqual(settingsOf(path.join(ep, 'held')).enabledMcpjsonServers, ['shopdb']);
    });
    it('the epic\'s check names that task', () => assert.ok(items(ep).some((l) => /^warn tasks without the epic's MCP servers as they are now in their \.claude\/settings\.json: held/.test(l))));
    wsg(['refresh', '--tasks', '--ws', ep], { env });
    it('and is quiet once it is refreshed', () => assert.ok(!items(ep).some((l) => /MCP/.test(l))));
    // A done task left out of a change, then reopened.
    wsg(['mcp', 'add', 'tracker', '--url', 'https://mcp.example.com/acme', '--ws', 'shop'], { env });
    it('a done task is left out of the change', () => assert.ok(!('enabledMcpjsonServers' in settingsOf(path.join(ep, 'old')))));
    const r = wsg(['status', 'shop/old', 'open'], { env });
    it('reopened, it gets the epic\'s servers at once', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(settingsOf(path.join(ep, 'old')).enabledMcpjsonServers, ['tracker']);
      assert.strictEqual(stateOf(path.join(ep, 'old')).status, 'open');
      assert.deepStrictEqual(stateOf(path.join(ep, 'old')).mcpRendered, { enabled: ['tracker'], denied: [] });
      assert.deepStrictEqual(jsonOf(wsg(['refresh', '--dry-run', '--ws', path.join(ep, 'old')], { env })).files, []);
    });
    // An owner's own .mcp.json that is no JSON, in an epic whose wsg servers are all gone.
    wsg(['mcp', 'remove', 'tracker', '--ws', 'shop'], { env });
    fs.writeFileSync(path.join(ep, '.mcp.json'), '// mine\n{}\n');
    it('an owner\'s .mcp.json with comments in an epic without wsg\'s servers: check says nothing about it', () => {
      const r2 = wsg(['check', ep, '--json'], { env });
      assert.ok(!items(ep).some((l) => /MCP|mcp\.json/.test(l)), items(ep).join('\n'));
      assert.notStrictEqual(jsonOf(r2).error && jsonOf(r2).error.code, 'internal');
    });
  }

  console.log('\nCodex: the block in .codex/config.toml of the epic and every task');
  {
    const { env: env0, ep } = epicRoot('codex-root');
    const cxHome = path.join(tmp, 'codex-home-2');
    fs.mkdirSync(cxHome);
    const cxConfig = path.join(cxHome, 'config.toml');
    fs.writeFileSync(cxConfig, 'model = "o3"\n\n[mcp_servers.github]\ncommand = "gh"\nenv = { GITHUB_TOKEN = "hidden-value-8" }\n');
    const env = { ...env0, CODEX_HOME: cxHome };
    for (const slug of ['cart', 'old', 'pay']) newTask(env, slug);
    wsg(['close', 'shop/old'], { env });
    const cart = path.join(ep, 'cart');
    const pay = path.join(ep, 'pay');
    const toml = (ws) => path.join(ws, '.codex', 'config.toml');
    // An owner's empty file in another task.
    fs.mkdirSync(path.join(pay, '.codex'));
    fs.writeFileSync(toml(pay), '');
    // The owner's own file in the task, before wsg writes anything there.
    const OWNER = '# mine\nmodel = "o4-mini"\n\n[mcp_servers.notes]\ncommand = "notes-mcp"\n';
    fs.mkdirSync(path.join(cart, '.codex'));
    fs.writeFileSync(toml(cart), OWNER);
    it('a new epic and its task have no .codex/config.toml of wsg\'s', () => assert.ok(!exists(toml(ep))));
    const add = wsg(['mcp', 'add', 'shopdb', '--env', 'SHOP_DB_TOKEN,SHOP_REGION=eu', '--ws', 'shop', '--json', '--', 'npx', '-y', 'shop-db-mcp'], { env });
    it('add: for both agents by default, the block in the epic and in the open task', () => {
      assert.strictEqual(add.code, 0, add.all);
      assert.deepStrictEqual(jsonOf(add).result.server.agents, ['claude', 'codex']);
      assert.ok(jsonOf(add).result.files.includes(toml(ep)));
      const text = read(toml(ep));
      assert.match(text, /^# wsg:mcp\n/);
      assert.ok(text.includes('[mcp_servers.shopdb]\ncommand = "npx"\nargs = ["-y", "shop-db-mcp"]\nenv_vars = ["SHOP_DB_TOKEN"]\n\n[mcp_servers.shopdb.env]\nSHOP_REGION = "eu"\n# /wsg:mcp\n'), text);
      assert.ok(read(toml(cart)).includes('[mcp_servers.shopdb]'));
    });
    it('the owner\'s bytes in the task\'s file stay as they were, the block after them', () => {
      assert.ok(read(toml(cart)).startsWith(`${OWNER}\n# wsg:mcp\n`));
    });
    it('the done task is left as it is', () => assert.ok(!exists(toml(path.join(ep, 'old')))));
    it('nothing of the Codex config leaks into the output', () => assert.ok(!add.all.includes('hidden-value-8')));
    it('an owner\'s empty file gets the block', () => assert.ok(read(toml(pay)).includes('[mcp_servers.shopdb]')));
    const clashAdd = wsg(['mcp', 'add', 'github', '--agent', 'codex', '--ws', 'shop', '--json', '--', 'srv'], { env });
    it('add --agent codex of a name the global Codex config has: refused with the hint', () => {
      assert.strictEqual(clashAdd.code, 2, clashAdd.all);
      assert.match(jsonOf(clashAdd).error.message, /Codex config .* has a server github too: .* --agent claude/);
      assert.ok(!stateOf(ep).mcp.servers.some((x) => x.name === 'github'));
    });
    it('the same name without --agent: added for Claude Code only, with a warning', () => {
      const r = wsg(['mcp', 'add', 'github', '--ws', 'shop', '--json', '--', 'srv'], { env });
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(jsonOf(r).result.server.agents, ['claude']);
      assert.ok(jsonOf(r).warnings.some((w) => /github is added for Claude Code only: your Codex config has a server by that name/.test(w)), r.all);
      assert.ok(!read(toml(ep)).includes('[mcp_servers.github]'));
      assert.strictEqual(wsg(['mcp', 'remove', 'github', '--ws', 'shop'], { env }).code, 0);
    });
    const narrow = wsg(['mcp', 'add', 'tracker', '--url', 'https://mcp.example.com/acme', '--bearer-env', 'ACME_TRACKER_TOKEN', '--agent', 'claude', '--ws', 'shop', '--json'], { env });
    it('--agent claude: in .mcp.json, not in the Codex block', () => {
      assert.strictEqual(narrow.code, 0, narrow.all);
      assert.deepStrictEqual(stateOf(ep).mcp.servers.find((x) => x.name === 'tracker').agents, ['claude']);
      assert.ok(readJson(path.join(ep, '.mcp.json')).mcpServers.tracker);
      assert.ok(!read(toml(ep)).includes('tracker'));
    });
    const onlyCodex = wsg(['mcp', 'add', 'docs', '--url', 'https://mcp.example.com/docs', '--bearer-env', 'ACME_DOCS_TOKEN', '--agent', 'codex', '--ws', 'shop', '--json'], { env });
    it('--agent codex: in the Codex block with its bearer variable, not in .mcp.json', () => {
      assert.strictEqual(onlyCodex.code, 0, onlyCodex.all);
      assert.ok(read(toml(cart)).includes('[mcp_servers.docs]\nurl = "https://mcp.example.com/docs"\nbearer_token_env_var = "ACME_DOCS_TOKEN"\n'));
      assert.ok(!readJson(path.join(ep, '.mcp.json')).mcpServers.docs);
      assert.ok(!settingsOf(ep).enabledMcpjsonServers.includes('docs'));
    });
    newTask(env, 'checkout');
    it('a task made after the servers were added gets the block at wsg new --epic', () => {
      const text = read(toml(path.join(ep, 'checkout')));
      assert.ok(text.includes('[mcp_servers.shopdb]') && text.includes('[mcp_servers.docs]'), text);
    });
    it('refresh again changes nothing: the epic, an owner\'s file, a new task', () => {
      for (const ws of [ep, cart, path.join(ep, 'checkout')]) assert.deepStrictEqual(jsonOf(wsg(['refresh', '--dry-run', '--ws', ws], { env })).files, [], ws);
    });

    // A global server turned off: for both when Codex knows it.
    const dis = wsg(['mcp', 'disable', 'github', '--ws', 'shop', '--json'], { env });
    it('disable without --agent, a name the Codex config has: off for both, enabled = false in every block', () => {
      assert.strictEqual(dis.code, 0, dis.all);
      assert.deepStrictEqual(jsonOf(dis).result.disabled, { claude: ['github'], codex: ['github'] });
      for (const ws of [ep, cart]) assert.ok(read(toml(ws)).includes('[mcp_servers.github]\nenabled = false\n'), ws);
      assert.deepStrictEqual(settingsOf(cart).deniedMcpServers, [{ serverName: 'github' }]);
      assert.ok(!dis.all.includes('hidden-value-8'));
    });
    const before = JSON.stringify([read(stateFile(ep)), read(toml(ep)), read(toml(cart))]);
    const ghost = wsg(['mcp', 'disable', 'slack', '--agent', 'codex', '--ws', 'shop', '--json'], { env });
    it('disable --agent codex of a name the Codex config lacks: invalid_input, nothing changed', () => {
      assert.strictEqual(ghost.code, 2, ghost.all);
      assert.strictEqual(jsonOf(ghost).error.code, 'invalid_input');
      assert.match(jsonOf(ghost).error.message, /has no server slack/);
      assert.strictEqual(JSON.stringify([read(stateFile(ep)), read(toml(ep)), read(toml(cart))]), before);
    });
    const skipped = jsonOf(wsg(['mcp', 'disable', 'slack', '--ws', 'shop', '--json'], { env }));
    it('disable without --agent of a name Codex lacks: Claude Code only, with a notice; no ghost entry', () => {
      assert.strictEqual(skipped.ok, true);
      assert.deepStrictEqual(skipped.result.disabled, { claude: ['github', 'slack'], codex: ['github'] });
      assert.ok(skipped.warnings.some((w) => /turned off for Claude Code only/.test(w)));
      assert.ok(!read(toml(ep)).includes('slack'));
    });
    const en = jsonOf(wsg(['mcp', 'enable', 'github', '--agent', 'codex', '--ws', 'shop', '--json'], { env }));
    it('enable --agent codex: on again in Codex only', () => {
      assert.strictEqual(en.ok, true);
      assert.deepStrictEqual(en.result.disabled, { claude: ['github', 'slack'], codex: [] });
      assert.ok(!read(toml(cart)).includes('github'));
      assert.ok(!('codex' in stateOf(ep).mcp.disabled));
    });
    it('a name turned off for Codex can\'t be the epic\'s own', () => {
      wsg(['mcp', 'disable', 'github', '--agent', 'codex', '--ws', 'shop'], { env });
      assert.match(wsg(['mcp', 'add', 'github', '--ws', 'shop', '--', 'srv'], { env }).err, /a global server the epic turns off/);
    });
    const list = jsonOf(wsg(['mcp', 'list', '--ws', 'shop', '--json'], { env }));
    it('list --json: per agent the names turned off, Codex\'s global servers, where its config is', () => {
      assert.deepStrictEqual(list.result.disabled, { claude: ['github', 'slack'], codex: ['github'] });
      assert.deepStrictEqual(list.result.global.codex, [{ name: 'github', transport: 'stdio' }]);
      assert.deepStrictEqual(list.result.codex, { home: cxHome, configFound: true });
      assert.ok(!JSON.stringify(list).includes('hidden-value-8'));
    });
    const plain = wsg(['mcp', 'list', '--ws', 'shop'], { env });
    it('list for people: the agents of each server, a line per agent', () => {
      assert.match(plain.out, /shopdb .*\[claude, codex\]/);
      assert.match(plain.out, /tracker .*\[claude\]/);
      assert.match(plain.out, /turned off \(claude\): github, slack/);
      assert.match(plain.out, /turned off \(codex\): github/);
      assert.match(plain.out, /user scope \(codex\): github \[stdio\]/);
    });
    // The Codex config lost the server: the render writes no ghost entry.
    fs.writeFileSync(cxConfig, 'model = "o3"\n');
    wsg(['refresh', '--ws', ep], { env });
    it('a name turned off that the Codex config no longer has: not rendered', () => {
      assert.ok(!read(toml(ep)).includes('github'));
      assert.deepStrictEqual(stateOf(ep).mcp.disabled.codex, ['github']);
    });
    // A global Codex server added later by the name of the epic's: left out for Codex, with a warning.
    fs.writeFileSync(cxConfig, 'model = "o3"\n\n[mcp_servers.shopdb]\nurl = "https://global.example.com/mcp"\n');
    const later = jsonOf(wsg(['refresh', '--tasks', '--json', '--ws', ep], { env }));
    it('a global Codex server by the epic\'s name, added later: the epic\'s left out of every block, with a warning', () => {
      assert.strictEqual(later.ok, true);
      assert.ok(later.warnings.some((w) => /MCP server shopdb is left out for Codex: your Codex config has a server by that name/.test(w)), later.warnings.join('\n'));
      for (const ws of [ep, cart]) assert.ok(!read(toml(ws)).includes('[mcp_servers.shopdb]'), ws);
      assert.ok(read(toml(ep)).includes('[mcp_servers.docs]'));
      assert.ok(readJson(path.join(ep, '.mcp.json')).mcpServers.shopdb, 'Claude Code keeps it');
    });
    fs.writeFileSync(cxConfig, 'model = "o3"\n');
    wsg(['refresh', '--tasks', '--ws', ep], { env });
    // The owner's own server by the epic's name in a task's file: the task still refreshes.
    fs.writeFileSync(toml(cart), `[mcp_servers.shopdb]\ncommand = "mine"\n\n${read(toml(cart))}`);
    const own = wsg(['refresh', '--json', '--ws', cart], { env });
    it('an owner\'s entry by an epic server\'s name in a task: refresh ok, the epic\'s left out there, with a warning', () => {
      assert.strictEqual(own.code, 0, own.all);
      assert.ok(jsonOf(own).warnings.some((w) => /MCP server shopdb is left out for Codex here: .*cart\/\.codex\/config\.toml has its own entry/.test(w)));
      const text = read(toml(cart));
      assert.ok(text.startsWith('[mcp_servers.shopdb]\ncommand = "mine"\n'));
      assert.strictEqual(text.split('[mcp_servers.shopdb]').length, 2, text);
      assert.ok(text.includes('[mcp_servers.docs]'));
    });
    it('and wsg mcp changes still reach that task', () => {
      const r = jsonOf(wsg(['mcp', 'remove', 'docs', '--ws', 'shop', '--json'], { env }));
      assert.strictEqual(r.ok, true);
      assert.deepStrictEqual(r.result.tasks.find((x) => x.task === 'cart').code, null);
      assert.ok(!read(toml(cart)).includes('[mcp_servers.docs]'));
      wsg(['mcp', 'add', 'docs', '--url', 'https://mcp.example.com/docs', '--bearer-env', 'ACME_DOCS_TOKEN', '--agent', 'codex', '--ws', 'shop'], { env });
    });
    fs.writeFileSync(toml(cart), read(toml(cart)).replace('[mcp_servers.shopdb]\ncommand = "mine"\n\n', ''));
    wsg(['refresh', '--ws', cart], { env });
    // An owner's server by the name of the epic's, in the epic's file.
    fs.writeFileSync(toml(ep), `[mcp_servers.pay]\ncommand = "mine"\n\n${read(toml(ep))}`);
    const clash = wsg(['mcp', 'add', 'pay', '--agent', 'codex', '--ws', 'shop', '--json', '--', 'srv'], { env });
    it('add --agent codex of a name the owner\'s part of .codex/config.toml has: refused, nothing written', () => {
      assert.strictEqual(clash.code, 2, clash.all);
      assert.match(jsonOf(clash).error.message, /config\.toml has a server pay that wsg did not put there/);
      assert.ok(!stateOf(ep).mcp.servers.some((x) => x.name === 'pay'));
    });
    it('without --agent: added for Claude Code only, with a warning; no warning about leaving it out', () => {
      const r = jsonOf(wsg(['mcp', 'add', 'pay', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(r.ok, true, JSON.stringify(r.error));
      assert.deepStrictEqual(r.result.server.agents, ['claude']);
      assert.ok(r.warnings.some((w) => /pay is added for Claude Code only: .*config\.toml has its own entry by that name/.test(w)), r.warnings.join('\n'));
      assert.ok(!r.warnings.some((w) => /pay is left out for Codex/.test(w)), r.warnings.join('\n'));
      assert.strictEqual(wsg(['mcp', 'remove', 'pay', '--ws', 'shop'], { env }).code, 0);
    });
    fs.writeFileSync(toml(ep), read(toml(ep)).replace('[mcp_servers.pay]\ncommand = "mine"\n\n', ''));
    for (const n of ['shopdb', 'tracker', 'docs']) wsg(['mcp', 'remove', n, '--ws', 'shop'], { env });
    wsg(['mcp', 'enable', 'github', '--ws', 'shop'], { env });
    wsg(['mcp', 'enable', 'slack', '--ws', 'shop'], { env });
    it('all gone: the owner\'s file is byte for byte as it was, wsg\'s own files are removed', () => {
      assert.strictEqual(read(toml(cart)), OWNER);
      assert.strictEqual(read(toml(pay)), '', 'an owner\'s empty file stays, empty');
      assert.ok(!exists(toml(ep)));
      assert.ok(!exists(toml(path.join(ep, 'checkout'))));
      assert.ok(!('mcp' in stateOf(ep)));
    });
    // A symlinked .codex: refused once there is something to write, ignored otherwise.
    const elsewhere = path.join(tmp, 'shared-codex');
    fs.mkdirSync(elsewhere);
    fs.rmSync(path.join(ep, 'checkout', '.codex'), { recursive: true, force: true });
    fs.symlinkSync(elsewhere, path.join(ep, 'checkout', '.codex'));
    it('a symlinked .codex and no servers: refresh ok, the link untouched', () => {
      const r = wsg(['refresh', '--ws', path.join(ep, 'checkout')], { env });
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
    });
    it('a symlinked .codex with a server to write: the rest of the task renders, Codex\'s part is left, with a warning', () => {
      const r = jsonOf(wsg(['mcp', 'add', 'shopdb', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(r.ok, true);
      assert.deepStrictEqual(r.result.tasks.find((x) => x.task === 'checkout').code, null);
      assert.deepStrictEqual(settingsOf(path.join(ep, 'checkout')).enabledMcpjsonServers, ['shopdb']);
      assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
      const own = wsg(['refresh', '--json', '--ws', path.join(ep, 'checkout')], { env });
      assert.strictEqual(own.code, 0, own.all);
      assert.ok(jsonOf(own).warnings.some((w) => /checkout\/\.codex is not a plain directory or file/.test(w)), own.all);
    });
    it('a symlinked .codex/config.toml: the same, the link and its target untouched', () => {
      fs.rmSync(path.join(ep, 'checkout', '.codex'));
      fs.mkdirSync(path.join(ep, 'checkout', '.codex'));
      const target = path.join(tmp, 'shared-config.toml');
      fs.writeFileSync(target, 'model = "o3"\n');
      fs.symlinkSync(target, toml(path.join(ep, 'checkout')));
      const own = wsg(['refresh', '--json', '--ws', path.join(ep, 'checkout')], { env });
      assert.strictEqual(own.code, 0, own.all);
      assert.ok(jsonOf(own).warnings.some((w) => /checkout\/\.codex\/config\.toml is not a plain directory or file/.test(w)), own.all);
      assert.strictEqual(read(target), 'model = "o3"\n');
      assert.ok(fs.lstatSync(toml(path.join(ep, 'checkout'))).isSymbolicLink());
    });
  }

  console.log('\nCodex: a global server turned off by the name of a Claude Code-only epic server');
  {
    const { env: env0, ep } = epicRoot('codex-own-claude-root');
    const cxHome = path.join(tmp, 'codex-home-own-claude');
    fs.mkdirSync(cxHome);
    fs.writeFileSync(path.join(cxHome, 'config.toml'), '[mcp_servers.github]\ncommand = "gh"\n');
    const env = { ...env0, CODEX_HOME: cxHome };
    newTask(env, 'cart');
    const cart = path.join(ep, 'cart');
    const toml = (ws) => path.join(ws, '.codex', 'config.toml');
    const tables = (ws) => read(toml(ws)).split('[mcp_servers.github]').length - 1;
    const files = () => JSON.stringify([read(path.join(ep, '.mcp.json')), ...[ep, cart].map((ws) => [read(stateFile(ws)), read(settingsFile(ws)), exists(toml(ws)) ? read(toml(ws)) : null])]);
    const items = (ws) => jsonOf(wsg(['check', ws, '--json'], { env })).result.sections.flatMap((x) => x.items.map((x2) => `${x2.level} ${x2.text}`));
    wsg(['mcp', 'add', 'shopdb', '--ws', 'shop', '--', 'srv'], { env });
    const added = jsonOf(wsg(['mcp', 'add', 'github', '--ws', 'shop', '--json', '--', 'srv'], { env }));
    it('add of a name Codex\'s config has: Claude Code only, the warning names no flag', () => {
      assert.strictEqual(added.ok, true, JSON.stringify(added.error));
      assert.deepStrictEqual(added.result.server.agents, ['claude']);
      const w = added.warnings.find((x) => /github is added for Claude Code only/.test(x));
      assert.ok(w, added.warnings.join('\n'));
      assert.doesNotMatch(w, /--agent|wsg /);
    });
    for (const agent of [[], ['--agent', 'claude']]) {
      it(`disable of that epic server ${agent.length ? 'with --agent claude' : 'without --agent'}: refused, nothing changed`, () => {
        const before = files();
        const r = wsg(['mcp', 'disable', 'github', ...agent, '--ws', 'shop', '--json'], { env });
        assert.strictEqual(r.code, 2, r.all);
        assert.match(jsonOf(r).error.message, /github is the epic's own server: it can't be turned off, only removed/);
        assert.strictEqual(files(), before);
      });
    }
    it('disable --agent codex of an epic server Codex gets too: refused', () => {
      const before = files();
      const r = wsg(['mcp', 'disable', 'shopdb', '--agent', 'codex', '--ws', 'shop', '--json'], { env });
      assert.strictEqual(r.code, 2, r.all);
      assert.match(jsonOf(r).error.message, /shopdb is the epic's own server/);
      assert.strictEqual(files(), before);
    });
    const off = wsg(['mcp', 'disable', 'github', '--agent', 'codex', '--ws', 'shop', '--json'], { env });
    it('disable --agent codex of the Claude Code-only one: Codex\'s global server off, one table in each block', () => {
      assert.strictEqual(off.code, 0, off.all);
      assert.deepStrictEqual(jsonOf(off).result.disabled, { claude: [], codex: ['github'] });
      assert.deepStrictEqual(stateOf(ep).mcp.disabled.codex, ['github']);
      for (const ws of [ep, cart]) {
        assert.strictEqual(tables(ws), 1, read(toml(ws)));
        assert.ok(read(toml(ws)).includes('[mcp_servers.github]\nenabled = false\n'), ws);
        assert.ok(settingsOf(ws).enabledMcpjsonServers.includes('github'), 'Claude Code keeps the epic\'s server');
        assert.ok(!(settingsOf(ws).deniedMcpServers || []).some((d) => d.serverName === 'github'), ws);
      }
    });
    it('wsg check: no fail', () => {
      for (const ws of [ep, cart]) assert.ok(!items(ws).some((l) => /^fail/.test(l)), items(ws).join('\n'));
    });
    it('enable --agent codex: as it was before', () => {
      const r = jsonOf(wsg(['mcp', 'enable', 'github', '--agent', 'codex', '--ws', 'shop', '--json'], { env }));
      assert.strictEqual(r.ok, true);
      assert.ok(!('codex' in stateOf(ep).mcp.disabled));
      for (const ws of [ep, cart]) assert.strictEqual(tables(ws), 0, read(toml(ws)));
      assert.ok(stateOf(ep).mcp.servers.some((x) => x.name === 'github'));
    });
    it('remove of the epic server while the name is off for Codex: enabled = false stays, one table', () => {
      wsg(['mcp', 'disable', 'github', '--agent', 'codex', '--ws', 'shop'], { env });
      const r = wsg(['mcp', 'remove', 'github', '--ws', 'shop'], { env });
      assert.strictEqual(r.code, 0, r.all);
      for (const ws of [ep, cart]) {
        assert.strictEqual(tables(ws), 1, read(toml(ws)));
        assert.ok(read(toml(ws)).includes('[mcp_servers.github]\nenabled = false\n'), ws);
      }
      assert.ok(!readJson(path.join(ep, '.mcp.json')).mcpServers.github);
    });
    it('add of a name off for Codex only: added for Claude Code only', () => {
      const r = jsonOf(wsg(['mcp', 'add', 'github', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(r.ok, true, JSON.stringify(r.error));
      assert.deepStrictEqual(r.result.server.agents, ['claude']);
      assert.deepStrictEqual(stateOf(ep).mcp.disabled.codex, ['github']);
      for (const ws of [ep, cart]) assert.strictEqual(tables(ws), 1, read(toml(ws)));
    });
    it('add --agent claude of a name off for Codex only: added', () => {
      wsg(['mcp', 'remove', 'github', '--ws', 'shop'], { env });
      const r = jsonOf(wsg(['mcp', 'add', 'github', '--agent', 'claude', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(r.ok, true, JSON.stringify(r.error));
      assert.deepStrictEqual(r.result.server.agents, ['claude']);
      wsg(['mcp', 'remove', 'github', '--ws', 'shop'], { env });
    });
    it('add of a name off for Codex that would go to Codex: refused as before', () => {
      // The global server gone: nothing makes the new server Claude Code's only.
      fs.writeFileSync(path.join(cxHome, 'config.toml'), 'model = "o3"\n');
      const r = wsg(['mcp', 'add', 'github', '--ws', 'shop', '--json', '--', 'srv'], { env });
      assert.strictEqual(r.code, 2, r.all);
      assert.match(jsonOf(r).error.message, /a global server the epic turns off/);
      assert.ok(!stateOf(ep).mcp.servers.some((x) => x.name === 'github'));
      // The owner's own entry by that name in the epic's file: Claude Code's only, so added.
      const mine = read(toml(ep));
      fs.writeFileSync(toml(ep), `[mcp_servers.github]\ncommand = "mine"\n\n${mine}`);
      const o = jsonOf(wsg(['mcp', 'add', 'github', '--ws', 'shop', '--json', '--', 'srv'], { env }));
      assert.strictEqual(o.ok, true, JSON.stringify(o.error));
      assert.deepStrictEqual(o.result.server.agents, ['claude']);
      assert.ok(o.warnings.some((w) => /github is added for Claude Code only: .*config\.toml has its own entry by that name/.test(w)), o.warnings.join('\n'));
      wsg(['mcp', 'remove', 'github', '--ws', 'shop'], { env });
      fs.writeFileSync(toml(ep), read(toml(ep)).replace('[mcp_servers.github]\ncommand = "mine"\n\n', ''));
      fs.writeFileSync(path.join(cxHome, 'config.toml'), '[mcp_servers.github]\ncommand = "gh"\n');
      wsg(['refresh', '--ws', ep], { env });
    });
    it('add of a name off for Claude Code: refused as before', () => {
      wsg(['mcp', 'disable', 'github', '--agent', 'claude', '--ws', 'shop'], { env });
      const r = wsg(['mcp', 'add', 'github', '--agent', 'claude', '--ws', 'shop', '--json', '--', 'srv'], { env });
      assert.strictEqual(r.code, 2, r.all);
      assert.match(jsonOf(r).error.message, /a global server the epic turns off/);
    });
  }

  console.log('\nCodex: an epic whose servers were added before wsg rendered Codex');
  {
    const { env: env0, ep } = epicRoot('migrate-root');
    const env = { ...env0, CODEX_HOME: path.join(tmp, 'codex-home-none') };
    newTask(env, 'cart');
    const cart = path.join(ep, 'cart');
    const toml = (ws) => path.join(ws, '.codex', 'config.toml');
    const RENAMED = { name: 'renamed', transport: 'stdio', command: 'srv', args: [], env: [{ name: 'A', value: '${B}' }], agents: ['claude'] };
    const ARGREF = { name: 'argref', transport: 'stdio', command: 'srv', args: ['--token', '${SHOP_T}'], env: [], agents: ['claude'] };
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO, HTTP, RENAMED, ARGREF], disabled: { claude: [] } } }));
    const rt = wsg(['refresh', '--ws', cart], { env });
    it('a task refreshed before its epic: the legacy servers in its block, but the rename', () => {
      assert.strictEqual(rt.code, 0, rt.all);
      const text = read(toml(cart));
      assert.ok(text.includes('[mcp_servers.shopdb]') && text.includes('[mcp_servers.tracker]'), text);
      assert.ok(!text.includes('renamed') && !text.includes('argref'));
      assert.ok(!('mcpDecided' in stateOf(ep)));
    });
    const r = jsonOf(wsg(['refresh', '--json', '--ws', ep], { env }));
    it('the epic\'s refresh writes the agents and the mark, warns about the server that stays Claude Code\'s', () => {
      assert.strictEqual(r.ok, true);
      assert.ok(r.warnings.some((w) => /MCP server renamed stays for Claude Code only/.test(w)), r.warnings.join('\n'));
      assert.ok(r.warnings.some((w) => /MCP server argref stays for Claude Code only/.test(w)), r.warnings.join('\n'));
      const st = stateOf(ep);
      assert.deepStrictEqual(st.mcpDecided, ['shopdb', 'tracker', 'renamed', 'argref']);
      assert.deepStrictEqual(st.mcp.servers.map((x) => [x.name, x.agents]), [['shopdb', ['claude', 'codex']], ['tracker', ['claude', 'codex']], ['renamed', ['claude']], ['argref', ['claude']]]);
      assert.ok(read(toml(ep)).includes('[mcp_servers.tracker]'));
    });
    it('once migrated: no warning, nothing to change', () => {
      const again = jsonOf(wsg(['refresh', '--json', '--dry-run', '--ws', ep], { env }));
      assert.deepStrictEqual(again.result.files, []);
      assert.ok(!again.warnings.some((w) => /stays for Claude Code only/.test(w)));
      assert.deepStrictEqual(jsonOf(wsg(['refresh', '--dry-run', '--ws', cart], { env })).files, []);
    });
    const only = wsg(['mcp', 'add', 'only', '--agent', 'claude', '--ws', 'shop', '--', 'srv'], { env });
    it('--agent claude sticks after a refresh', () => {
      assert.strictEqual(only.code, 0, only.all);
      wsg(['refresh', '--ws', ep], { env });
      assert.deepStrictEqual(stateOf(ep).mcp.servers.find((x) => x.name === 'only').agents, ['claude']);
      assert.ok(!read(toml(ep)).includes('[mcp_servers.only]'));
    });
    // A legacy epic changed by wsg mcp: the write migrates it too.
    const { env: envB, ep: epB } = epicRoot('migrate-cmd-root', 'acme');
    setState(epB, (s) => ({ ...s, mcp: { servers: [STDIO], disabled: { claude: [] } } }));
    const add = jsonOf(wsg(['mcp', 'add', 'shop2', '--ws', 'acme', '--json', '--', 'srv'], { env: { ...envB, CODEX_HOME: path.join(tmp, 'codex-home-none') } }));
    it('wsg mcp add on a legacy epic: the old server goes to both, the mark is set', () => {
      assert.strictEqual(add.ok, true);
      assert.deepStrictEqual(stateOf(epB).mcpDecided, ['shopdb', 'shop2']);
      assert.deepStrictEqual(stateOf(epB).mcp.servers.map((x) => x.agents), [['claude', 'codex'], ['claude', 'codex']]);
    });
    // A state-only change (the mark of unreleased builds dropped) by a toggle that changes nothing.
    const { env: envC, ep: epC } = epicRoot('migrate-toggle-root', 'acme');
    setState(epC, (s) => ({ ...s, mcp: { servers: [], disabled: { claude: ['github'] } } }));
    const envC2 = { ...envC, CODEX_HOME: path.join(tmp, 'codex-home-none') };
    wsg(['refresh', '--ws', epC], { env: envC2 });
    setState(epC, (s) => ({ ...s, mcpAgents: 2 }));
    const plainNoop = wsg(['mcp', 'enable', 'slack', '--ws', 'acme'], { env: envC2 });
    it('a toggle that changes only the state: no restart notice, restartNeeded false', () => {
      assert.strictEqual(plainNoop.code, 0, plainNoop.all);
      assert.doesNotMatch(plainNoop.all, /Restart the agent sessions/);
      const j = jsonOf(wsg(['mcp', 'disable', 'github', '--agent', 'claude', '--ws', 'acme', '--json'], { env: envC2 }));
      assert.strictEqual(j.result.restartNeeded, false);
      assert.ok(!('mcpAgents' in stateOf(epC)) && !('mcpDecided' in stateOf(epC)));
    });
    // Mixed versions: a server added by an older wsg after this one decided the others.
    const { env: envD, ep: epD } = epicRoot('mixed-root', 'acme');
    const envD2 = { ...envD, CODEX_HOME: path.join(tmp, 'codex-home-none') };
    const OLD = { name: 'older', transport: 'stdio', command: 'srv', args: [], env: [], agents: ['claude'] };
    setState(epD, (s) => ({ ...s, mcp: { servers: [{ ...STDIO, agents: ['claude'] }, OLD], disabled: { claude: [] } }, mcpDecided: ['shopdb'] }));
    const rd = jsonOf(wsg(['refresh', '--json', '--ws', epD], { env: envD2 }));
    it('a server not in mcpDecided (an older wsg added it) migrates; a decided Claude-only one stays', () => {
      assert.strictEqual(rd.ok, true);
      assert.deepStrictEqual(stateOf(epD).mcp.servers.map((x) => [x.name, x.agents]), [['shopdb', ['claude']], ['older', ['claude', 'codex']]]);
      assert.deepStrictEqual(stateOf(epD).mcpDecided, ['shopdb', 'older']);
      assert.ok(read(path.join(epD, '.codex', 'config.toml')).includes('[mcp_servers.older]'));
      assert.ok(!read(path.join(epD, '.codex', 'config.toml')).includes('shopdb'));
    });
    it('removing a server drops its name from mcpDecided', () => {
      assert.strictEqual(wsg(['mcp', 'remove', 'older', '--ws', 'acme'], { env: envD2 }).code, 0);
      assert.deepStrictEqual(stateOf(epD).mcpDecided, ['shopdb']);
      assert.strictEqual(wsg(['mcp', 'remove', 'shopdb', '--ws', 'acme'], { env: envD2 }).code, 0);
      assert.ok(!('mcpDecided' in stateOf(epD)));
    });
  }

  console.log('\nCodex: a legacy server named like a global one; restartNeeded from the tasks');
  {
    const { env: env0, ep } = epicRoot('legacy-global-root');
    const home = path.join(tmp, 'codex-home-legacy');
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'config.toml'), '[mcp_servers.shopdb]\nurl = "https://global.example.com/mcp"\n');
    const env = { ...env0, CODEX_HOME: home };
    newTask(env, 'cart');
    setState(ep, (s) => ({ ...s, mcp: { servers: [STDIO, HTTP], disabled: { claude: [] } } }));
    const r = jsonOf(wsg(['refresh', '--json', '--ws', ep], { env }));
    it('migration: a legacy server whose name the Codex config has stays Claude Code\'s, with a warning', () => {
      assert.strictEqual(r.ok, true);
      assert.ok(r.warnings.some((w) => /MCP server shopdb stays for Claude Code only: your Codex config has a server by that name/.test(w)), r.warnings.join('\n'));
      assert.deepStrictEqual(stateOf(ep).mcp.servers.map((x) => [x.name, x.agents]), [['shopdb', ['claude']], ['tracker', ['claude', 'codex']]]);
      assert.ok(!read(path.join(ep, '.codex', 'config.toml')).includes('shopdb'));
    });
    it('and says it once: the next refresh warns about nothing and changes nothing', () => {
      const again = jsonOf(wsg(['refresh', '--json', '--ws', ep], { env }));
      assert.ok(!again.warnings.some((w) => /shopdb/.test(w)), again.warnings.join('\n'));
      assert.deepStrictEqual(again.result.files, []);
    });
    // A task left behind (busy), then a toggle that changes nothing in the epic itself.
    wsg(['refresh', '--ws', path.join(ep, 'cart')], { env });
    const lockFile = path.join(ep, 'cart', '.claude', 'wsg.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    wsg(['mcp', 'add', 'db', '--ws', 'shop', '--', 'srv'], { env });
    fs.rmSync(lockFile);
    const only = jsonOf(wsg(['mcp', 'enable', 'nothing-off', '--ws', 'shop', '--json'], { env }));
    it('restartNeeded when only a task\'s files change', () => {
      assert.strictEqual(only.ok, true);
      assert.deepStrictEqual(only.result.files, []);
      assert.strictEqual(only.result.restartNeeded, true);
      assert.deepStrictEqual(settingsOf(path.join(ep, 'cart')).enabledMcpjsonServers, ['shopdb', 'tracker', 'db']);
    });
    it('and not once the task is up to date', () => {
      assert.strictEqual(jsonOf(wsg(['mcp', 'enable', 'nothing-off', '--ws', 'shop', '--json'], { env })).result.restartNeeded, false);
    });
  }

  console.log('\nwsg check: the Codex block, ghosts, the owner\'s text, drift, trust');
  {
    const { env: env0, ep } = epicRoot('check-codex-root');
    const cxHome = path.join(tmp, 'codex-home-check');
    fs.mkdirSync(cxHome);
    const cxConfig = path.join(cxHome, 'config.toml');
    const GLOBAL = '[mcp_servers.github]\ncommand = "gh"\n\n[mcp_servers.slack]\nurl = "https://slack.example.com/mcp"\n';
    fs.writeFileSync(cxConfig, GLOBAL);
    const env = { ...env0, CODEX_HOME: cxHome, SHOP_DB_TOKEN: 'x' };
    for (const slug of ['cart', 'old']) newTask(env, slug);
    const cart = path.join(ep, 'cart');
    const old = path.join(ep, 'old');
    const toml = (ws) => path.join(ws, '.codex', 'config.toml');
    const items = (ws, e = env) => {
      const j = jsonOf(wsg(['check', ws, '--json'], { env: e }));
      return j.result.sections.flatMap((x) => x.items.map((x2) => `${x2.level} ${x2.text}`));
    };
    const has = (list, re) => list.some((l) => re.test(l));
    const trust = (paths) => fs.writeFileSync(cxConfig, `${GLOBAL}${paths.map((p) => `\n[projects.${JSON.stringify(p)}]\ntrust_level = "trusted"\n`).join('')}`);
    wsg(['mcp', 'add', 'shopdb', '--env', 'SHOP_DB_TOKEN', '--ws', 'shop', '--', 'srv'], { env });
    wsg(['mcp', 'disable', 'github', '--ws', 'shop'], { env });
    wsg(['close', 'shop/old'], { env });
    const untrusted = items(ep);
    it('untrusted folders with a block: one warning naming the epic and the open task, not the done one', () => {
      const l = untrusted.find((x) => /Codex does not trust/.test(x));
      assert.ok(l, untrusted.join('\n'));
      assert.match(l, /^warn Codex does not trust the folder of the epic, task cart: Codex ignores a project's \.codex\/config\.toml until the folder is trusted: trust it in Codex once .*wsg does not write ~\/\.codex\/config\.toml/);
      assert.ok(!/task old/.test(l));
    });
    it('the epic: an ok line for Codex and the Codex trust note', () => {
      assert.ok(has(untrusted, /^ok MCP for Codex: 1 server of the epic, 1 global turned off/), untrusted.join('\n'));
      assert.ok(has(untrusted, /^info in Codex, a folder's \.codex\/config\.toml counts only once Codex trusts that folder/));
    });
    it('the task\'s own check: this folder, by its real path', () => {
      assert.ok(has(items(cart), new RegExp(`^warn Codex does not trust this folder \\(${fs.realpathSync(cart).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`)));
    });
    trust([fs.realpathSync(ep), fs.realpathSync(cart)]);
    const clean = items(ep);
    it('trusted, up to date: no warning or failure about MCP or Codex', () => {
      assert.ok(!has(clean, /^(warn|fail) .*(MCP|Codex|codex)/), clean.join('\n'));
      assert.ok(!has(items(cart), /^(warn|fail) .*(MCP|Codex|codex)/));
    });
    it('no Codex config at all: no trust warning', () => {
      const e = { ...env, CODEX_HOME: path.join(tmp, 'no-codex-here') };
      assert.ok(!has(items(cart, e), /Codex does not trust/));
    });

    // The owner's own table for the global server the epic turns off: theirs, not a failure.
    const cartBlock = read(toml(cart));
    fs.writeFileSync(toml(cart), `[mcp_servers.github]\nenabled = false\n\n${cartBlock}`);
    const offRefresh = jsonOf(wsg(['refresh', '--json', '--ws', cart], { env }));
    it('the owner\'s table for a global server the epic turns off: refresh says so apart, check does not fail', () => {
      assert.strictEqual(offRefresh.ok, true);
      assert.ok(offRefresh.warnings.some((w) => /has its own entry for github, which the epic turns off for Codex/.test(w)), offRefresh.warnings.join('\n'));
      assert.ok(!offRefresh.warnings.some((w) => /the epic's MCP server github is left out/.test(w)));
      assert.ok(!read(toml(cart)).slice(read(toml(cart)).indexOf('# wsg:mcp')).includes('github'));
      const l = items(cart);
      assert.ok(!has(l, /^fail .*(MCP|Codex|codex)/), l.join('\n'));
    });
    fs.writeFileSync(toml(cart), cartBlock);

    // Drift: the task's block edited by hand.
    const cartText = read(toml(cart));
    fs.writeFileSync(toml(cart), cartText.replace('command = "srv"', 'command = "edited"'));
    it('a task\'s block edited by hand: named in the epic\'s check, warned in its own', () => {
      assert.ok(has(items(ep), /^warn tasks without the epic's MCP servers as they are now in their \.codex\/config\.toml: cart — run wsg refresh --tasks here/), items(ep).join('\n'));
      assert.ok(has(items(cart), /^warn \.codex\/config\.toml is not the epic's MCP servers for Codex as they are now — run wsg refresh/));
    });
    fs.writeFileSync(toml(cart), cartText);

    // A ghost: the global server goes from the Codex config, the blocks still turn it off.
    fs.writeFileSync(cxConfig, read(cxConfig).replace('[mcp_servers.github]\ncommand = "gh"\n\n', ''));
    // The done task's block, as the last render left it before it was closed.
    fs.mkdirSync(path.join(old, '.codex'), { recursive: true });
    fs.writeFileSync(toml(old), read(toml(ep)));
    const ghost = items(ep);
    it('ghost: an enabled = false for a name the Codex config lacks fails, in the epic and every task, a done one too', () => {
      for (const where of ['', 'cart/', 'old/']) {
        assert.ok(ghost.some((l) => l.startsWith(`fail ${where}.codex/config.toml: wsg's block turns off github for Codex (enabled = false), but your Codex config`)), `${where}\n${ghost.join('\n')}`);
      }
    });
    it('and the intent itself is stale: a warning with the way out', () => {
      assert.ok(has(ghost, /^warn MCP: turned off for Codex, but your Codex config has no server by that name now: github — .*wsg mcp enable <name> --agent codex/), ghost.join('\n'));
    });
    it('the done task\'s own check fails on it too', () => assert.ok(has(items(old), /^fail \.codex\/config\.toml: wsg's block turns off github/)));
    it('wsg check exits 1 on it', () => assert.strictEqual(wsg(['check', ep], { env }).code, 1));
    wsg(['refresh', '--ws', ep], { env });
    wsg(['refresh', '--ws', cart], { env });
    it('a refresh takes the ghost out of the open workspaces', () => {
      assert.ok(!read(toml(ep)).includes('github'));
      assert.ok(!has(items(cart), /turns off github/));
    });
    fs.rmSync(path.join(old, '.codex'), { recursive: true });
    setState(ep, (st) => ({ ...st, mcp: { ...st.mcp, disabled: { claude: ['github'] } } }));

    // The owner's text defines a server of the epic: refused where wsg would open it twice.
    fs.writeFileSync(toml(cart), `[mcp_servers.shopdb]\ncommand = "mine"\n\n${read(toml(cart))}`);
    it('the owner\'s part defines a server of the epic: a failure naming it', () => {
      assert.ok(has(items(cart), /^fail .*\.codex\/config\.toml defines the epic's MCP server shopdb outside wsg's block/), items(cart).join('\n'));
    });
    fs.writeFileSync(toml(cart), '# wsg:mcp\n# wsg:mcp\n[mcp_servers.shopdb]\ncommand = "srv"\n# /wsg:mcp\n');
    it('two begin markers: a failure, refresh refuses', () => {
      const l = items(cart);
      assert.ok(has(l, /^fail .*has half of wsg's block, or two.* — wsg refresh refuses this workspace until then/), l.join('\n'));
    });
    fs.writeFileSync(toml(cart), 'mcp_servers = { notes = { command = "n" } }\n');
    it('mcp_servers as one inline value: a failure', () => assert.ok(has(items(cart), /^fail .*sets mcp_servers as one value/)));
    wsg(['refresh', '--ws', cart], { env });
    fs.writeFileSync(toml(cart), 'model = "o3"\n');
    wsg(['refresh', '--ws', cart], { env });
    fs.appendFileSync(toml(cart), 'stray = 1\n');
    it('keys right after the block: a failure', () => assert.ok(has(items(cart), /^fail .*keys right after the # \/wsg:mcp line/), items(cart).join('\n')));

    // An archived epic is left as it is: only an entry that stops Codex there is said.
    setState(ep, (st) => ({ ...st, version: 4, archive: { date: '2026-12-01', sources: [], cascade: [] } }));
    fs.writeFileSync(cxConfig, '[mcp_servers.slack]\nurl = "https://slack.example.com/mcp"\n');
    fs.writeFileSync(toml(ep), read(toml(ep)).replace('command = "srv"', 'command = "edited"').replace('# /wsg:mcp', '\n[mcp_servers.gone]\nenabled = false\n# /wsg:mcp'));
    const arch = items(ep);
    it('an archived epic: a ghost in its block still fails', () => assert.ok(has(arch, /^fail \.codex\/config\.toml: wsg's block turns off gone/), arch.join('\n')));
    it('an archived epic: no drift or trust warning for its own file, no ok line for Codex', () => {
      assert.ok(!has(arch, /^warn \.codex\/config\.toml is not/), arch.join('\n'));
      assert.ok(!has(arch, /Codex does not trust .*the epic/), arch.join('\n'));
      assert.ok(!has(arch, /^ok MCP for Codex/), arch.join('\n'));
    });
  }

  console.log('\nthe render helpers');
  {
    it('mergeList: an owner\'s denied entry with more keys than serverName is never taken as wsg\'s', () => {
      const r = M.mergeList([{ serverName: 'a', note: 'mine' }], [], ['a'], 'serverName', 'f', 'deniedMcpServers');
      assert.deepStrictEqual(r.list, [{ serverName: 'a', note: 'mine' }]);
      assert.strictEqual(r.changed, false);
    });
    it('mergeList: nothing to render and nothing rendered: no key added', () => {
      const r = M.mergeList(undefined, [], [], null, 'f', 'enabledMcpjsonServers');
      assert.strictEqual(r.changed, false);
    });
    it('globalClaude: names and transports from $CLAUDE_CONFIG_DIR/.claude.json, nothing else', () => {
      const dir = path.join(tmp, 'gc');
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: { zeta: { command: 'z', env: { T: 'secret-value' } }, alpha: { type: 'http', url: 'https://x/?token=secret-value' }, beta: { url: 'https://y' } }, projects: {} }));
      const g = M.globalClaude({ CLAUDE_CONFIG_DIR: dir, HOME: home });
      assert.deepStrictEqual(g, [{ name: 'alpha', transport: 'http' }, { name: 'beta', transport: 'http' }, { name: 'zeta', transport: 'stdio' }]);
      assert.doesNotMatch(JSON.stringify(g), /secret-value/);
    });
    it('globalClaude: no file, or one that does not read: none', () => {
      assert.deepStrictEqual(M.globalClaude({ CLAUDE_CONFIG_DIR: path.join(tmp, 'nowhere'), HOME: home }), []);
    });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed === 0 ? `\n${passed} checks passed, ${skipped} blocks skipped\n` : `\nfailed: ${failed}, ${passed} passed, ${skipped} blocks skipped\n`);
  finished = true;
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => {
  console.log(`\nFAIL  ${e.stack || e}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  finished = true;
  process.exit(1);
});
