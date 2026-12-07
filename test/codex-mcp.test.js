'use strict';

// lib/codex-mcp.js: an epic's MCP servers as a marked block of .codex/config.toml — TOML out, the
// line scanner that reads server names (the owner's part of the file, the global Codex config) and
// the block written into the owner's file. Pure functions, a scratch CODEX_HOME; no real config read.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.WSG_LANG = 'en';

const ROOT = path.resolve(__dirname, '..');
const C = require(path.join(ROOT, 'lib', 'codex-mcp.js'));
require(path.join(ROOT, 'lib', 'i18n')).init('en');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-codex-mcp-')));

let failed = 0;
let passed = 0;
const it = (name, fn) => {
  try { fn(); passed++; console.log(`  ok    ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
};

const STDIO = { name: 'shopdb', transport: 'stdio', command: 'npx', args: ['-y', 'shop-db-mcp'], env: [{ name: 'SHOP_DB_TOKEN' }, { name: 'SHOP_REGION', value: 'eu' }], agents: ['claude', 'codex'] };
const HTTP = { name: 'tracker', transport: 'http', url: 'https://mcp.example.com/acme', bearerEnv: 'ACME_TRACKER_TOKEN', agents: ['claude', 'codex'] };
const FILE = '/x/.codex/config.toml';
const wanted = (servers, disabled = []) => ({ servers, disabled });
const render = (text, w) => C.renderCodexConfig(text, w, FILE);
const BLOCK = (w) => `${C.blockLines(w).join('\n')}\n`;

console.log('\nTOML out');
{
  it('a basic string escapes quotes, backslashes and control characters', () => {
    assert.strictEqual(C.tomlString('a"b\\c\td\ne\u0001'), '"a\\"b\\\\c\\td\\ne\\u0001"');
  });
  it('a key is bare when it can be, quoted otherwise', () => {
    assert.strictEqual(C.tomlKey('shop-db_1'), 'shop-db_1');
    assert.strictEqual(C.tomlKey('plugin:acme:docs'), '"plugin:acme:docs"');
    assert.strictEqual(C.tomlKey('a b'), '"a b"');
  });
  it('stdio: command, args, env_vars for the forwarded variables, an env table for the literals', () => {
    assert.deepStrictEqual(C.serverLines(STDIO), [
      '[mcp_servers.shopdb]', 'command = "npx"', 'args = ["-y", "shop-db-mcp"]', 'env_vars = ["SHOP_DB_TOKEN"]',
      '', '[mcp_servers.shopdb.env]', 'SHOP_REGION = "eu"',
    ]);
  });
  it('stdio without args or variables: only the command', () => {
    assert.deepStrictEqual(C.serverLines({ ...STDIO, args: [], env: [] }), ['[mcp_servers.shopdb]', 'command = "npx"']);
  });
  it('NAME=${NAME} is a plain forward', () => {
    const s = { ...STDIO, env: [{ name: 'SHOP_DB_TOKEN', value: '${SHOP_DB_TOKEN}' }] };
    assert.ok(C.codexReady(s));
    assert.deepStrictEqual(C.serverLines(s).slice(3), ['env_vars = ["SHOP_DB_TOKEN"]']);
  });
  it('a rename (NAME=${OTHER}) or text around ${...} can\'t go to Codex', () => {
    assert.ok(C.expands({ name: 'A', value: '${B}' }));
    assert.ok(C.expands({ name: 'A', value: 'x${A}' }));
    assert.ok(!C.expands({ name: 'A', value: 'plain' }));
    assert.ok(!C.codexReady({ ...STDIO, env: [{ name: 'A', value: '${B}' }] }));
    assert.deepStrictEqual(C.codexBlocker({ ...STDIO, env: [{ name: 'A', value: '${B}' }] }), { env: 'A' });
  });
  it('${...} in the command, an argument or the URL can\'t go to Codex either', () => {
    assert.deepStrictEqual(C.codexBlocker({ ...STDIO, command: '${HOME}/bin/srv' }), { where: 'command' });
    assert.deepStrictEqual(C.codexBlocker({ ...STDIO, args: ['--token', '${SHOP_T}'] }), { where: 'args' });
    assert.deepStrictEqual(C.codexBlocker({ ...HTTP, url: 'https://h/mcp?token=${SHOP_T}' }), { where: 'url' });
    assert.strictEqual(C.codexBlocker(STDIO), null);
    assert.strictEqual(C.codexBlocker(HTTP), null);
  });
  it('http: url and bearer_token_env_var', () => {
    assert.deepStrictEqual(C.serverLines(HTTP), ['[mcp_servers.tracker]', 'url = "https://mcp.example.com/acme"', 'bearer_token_env_var = "ACME_TRACKER_TOKEN"']);
    assert.deepStrictEqual(C.serverLines({ ...HTTP, bearerEnv: null }), ['[mcp_servers.tracker]', 'url = "https://mcp.example.com/acme"']);
  });
  it('the args escaped', () => {
    assert.strictEqual(C.serverLines({ ...STDIO, args: ['say "hi"', 'C:\\x'], env: [] })[2], 'args = ["say \\"hi\\"", "C:\\\\x"]');
  });
  it('codexWanted: only servers for codex that it can take, only disabled names Codex knows', () => {
    const mcp = { servers: [STDIO, { ...HTTP, agents: ['claude'] }, { ...STDIO, name: 'renamed', env: [{ name: 'A', value: '${B}' }] }], disabled: { claude: ['x'], codex: ['github', 'ghost'] } };
    const w = C.codexWanted(mcp, ['github', 'other']);
    assert.deepStrictEqual(w.servers.map((s) => s.name), ['shopdb']);
    assert.deepStrictEqual(w.disabled, ['github']);
    assert.deepStrictEqual(w.clashes, []);
    assert.deepStrictEqual(C.codexWanted(undefined, []), { servers: [], disabled: [], clashes: [] });
  });
  it('codexWanted: a server whose name the Codex config has is left out, as a clash', () => {
    const w = C.codexWanted({ servers: [STDIO, HTTP], disabled: { claude: [] } }, ['shopdb']);
    assert.deepStrictEqual(w.servers.map((s) => s.name), ['tracker']);
    assert.deepStrictEqual(w.clashes, ['shopdb']);
  });
  it('needsGlobal: only with a server for codex or a name turned off for it', () => {
    assert.strictEqual(C.needsGlobal(undefined), false);
    assert.strictEqual(C.needsGlobal({ servers: [{ ...STDIO, agents: ['claude'] }], disabled: { claude: ['x'] } }), false);
    assert.strictEqual(C.needsGlobal({ servers: [STDIO], disabled: { claude: [] } }), true);
    assert.strictEqual(C.needsGlobal({ servers: [], disabled: { claude: [], codex: ['x'] } }), true);
  });
  it('the block: markers around the servers, then enabled = false for the names turned off', () => {
    const lines = C.blockLines(wanted([HTTP], ['github', 'my server']));
    assert.strictEqual(lines[0], '# wsg:mcp');
    assert.strictEqual(lines[lines.length - 1], '# /wsg:mcp');
    assert.ok(lines.join('\n').includes('[mcp_servers.github]\nenabled = false'));
    assert.ok(lines.join('\n').includes('[mcp_servers."my server"]\nenabled = false'));
    assert.deepStrictEqual(C.blockLines(wanted([])), []);
  });
}

console.log('\nthe scanner');
{
  const names = (text) => [...C.scan(text).names.keys()];
  it('names, as the global config is read: headers bare and quoted with keys; a sub-table or an empty header alone is no server', () => {
    const text = '[mcp_servers.a]\ncommand = "x"\n[mcp_servers."b c"]\nurl = "https://h"\n[mcp_servers.d.env]\nX = "1"\n[mcp_servers . \'e\']\n[mcp_servers.f.tools.query]\napproval_mode = "approve"\n[mcp_servers . \'g\']\nenabled = false\n[mcp_servers.h]\ntools.q.approval_mode = "approve"\n';
    assert.deepStrictEqual(names(text), ['a', 'b c', 'g', 'h']);
    assert.strictEqual(C.scan(text).names.get('b c').url, true);
    assert.strictEqual(C.scan(text).names.get('a').url, false);
  });
  it('opens: every [mcp_servers.NAME] table the text opens or creates — an empty header too; a deeper sub-table header not', () => {
    const text = '[mcp_servers.a]\ncommand = "x"\n[mcp_servers.d.env]\nX = "1"\n[mcp_servers . \'e\']\n[mcp_servers.f.tools.query]\napproval_mode = "approve"\n[mcp_servers.h]\ntools.q.approval_mode = "approve"\n';
    assert.deepStrictEqual([...C.scan(text).opens].sort(), ['a', 'e', 'h']);
    assert.deepStrictEqual([...C.scan(text).envOpens], ['d']);
  });
  it('opens: dotted keys through the table, at the top and under [mcp_servers]; a value for it', () => {
    const at = (text) => { const r = C.scan(text); return [[...r.opens].sort(), [...r.envOpens].sort()]; };
    assert.deepStrictEqual(at('mcp_servers.db.env.B = "2"\n'), [['db'], ['db']]);
    assert.deepStrictEqual(at('mcp_servers.db.tools.x.approval_mode = "approve"\n'), [['db'], []]);
    assert.deepStrictEqual(at('[mcp_servers]\ndb.env.B = "2"\n'), [['db'], ['db']]);
    assert.deepStrictEqual(at('[mcp_servers]\ndb = { command = "x" }\n'), [['db'], []]);
    assert.deepStrictEqual(at('[mcp_servers.db]\nenv.B = "2"\n'), [['db'], ['db']]);
    assert.deepStrictEqual(at('[mcp_servers.db.tools.x]\napproval_mode = "approve"\n'), [[], []]);
    assert.deepStrictEqual(at('[mcp_servers.db.env.X]\na = 1\n'), [[], []]);
  });
  it('keys under [mcp_servers], dotted keys at the top, inline tables', () => {
    const text = '[mcp_servers]\nf = { url = "https://h" }\ng.command = "x"\n';
    assert.deepStrictEqual(names(text), ['f', 'g']);
    assert.strictEqual(C.scan(text).names.get('f').url, true);
    assert.deepStrictEqual(names('mcp_servers.h.command = "x"\n'), ['h']);
  });
  it('mcp_servers set as one value', () => {
    assert.strictEqual(C.scan('mcp_servers = { a = { command = "x" } }\n').inline, true);
    assert.strictEqual(C.scan('[mcp_servers.a]\n').inline, false);
  });
  it('other tables, comments, and headers inside multi-line strings or arrays do not count', () => {
    const text = [
      'model = "o3"', '# [mcp_servers.commented]', '[projects."/tmp/x"]', 'trust_level = "trusted"',
      'notes = """', '[mcp_servers.instring]', '"""', 'list = [', '  "[mcp_servers.inarray]",', ']', '[[profiles]]', 'name = "p"',
    ].join('\n');
    assert.deepStrictEqual(names(text), []);
  });
  it('CRLF lines read the same', () => assert.deepStrictEqual(names('[mcp_servers.a]\r\ncommand = "x"\r\n'), ['a']));
  it('a \\U or \\u escape that is no Unicode scalar value: no crash, the key reads as no name', () => {
    for (const k of ['"\\UFFFFFFFF"', '"\\U00110000"', '"\\uD800"', '"\\u12"', '"\\UZZZZZZZZ"']) {
      assert.strictEqual(C.dottedKey(`${k} = 1`), null, k);
      assert.deepStrictEqual(names(`[mcp_servers.${k}]\ncommand = "x"\n[mcp_servers.ok]\ncommand = "y"\n`), ['ok'], k);
    }
    assert.deepStrictEqual(C.dottedKey('"\\U0001F600" = 1').segs, ['\u{1F600}']);
  });
  it('globalCodex: names and transports from $CODEX_HOME/config.toml, nothing else', () => {
    const home = path.join(tmp, 'codex-home');
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'config.toml'), '[mcp_servers.zeta]\ncommand = "z"\nenv = { T = "secret-value" }\n\n[mcp_servers.alpha]\nurl = "https://x/?token=secret-value"\n');
    const g = C.globalCodex({ CODEX_HOME: home, HOME: tmp });
    assert.deepStrictEqual(g, { home, found: true, servers: [{ name: 'alpha', transport: 'http' }, { name: 'zeta', transport: 'stdio' }], trusted: [] });
    assert.doesNotMatch(JSON.stringify(g), /secret-value/);
  });
  it('globalCodex: no file gives none; without CODEX_HOME it is ~/.codex', () => {
    assert.deepStrictEqual(C.globalCodex({ CODEX_HOME: path.join(tmp, 'nowhere'), HOME: tmp }), { home: path.join(tmp, 'nowhere'), found: false, servers: [], trusted: [] });
    assert.strictEqual(C.globalCodex({ HOME: tmp }).home, path.join(tmp, '.codex'));
  });
  it('trustedProjects: [projects."<path>"] and the dotted form with trust_level = "trusted"; untrusted and other keys not', () => {
    const text = [
      '[projects."/w/shop"]', 'trust_level = "trusted"', '',
      "[projects.'/w/shop/cart']", "trust_level = 'trusted' # mine", '',
      '[projects."/w/other"]', 'trust_level = "untrusted"', '',
      '[projects."/w/note"]', 'note = "trusted"', '',
      '[mcp_servers.x]', 'command = "x"', 'projects."/w/top".trust_level = "trusted"', '',
    ].join('\n');
    assert.deepStrictEqual(C.trustedProjects(text), ['/w/shop', '/w/shop/cart']);
    assert.deepStrictEqual(C.trustedProjects('projects."/w/top".trust_level = "trusted"\n'), ['/w/top']);
    const q = '"'.repeat(3);
    assert.deepStrictEqual(C.trustedProjects(`x = ${q}\n[projects."/w/fake"]\ntrust_level = "trusted"\n${q}\n`), []);
  });
  it('blockDisabled: the enabled = false names inside wsg\'s block only; none without a block or with broken markers', () => {
    const text = `[mcp_servers.mine]\nenabled = false\n\n${BLOCK(wanted([STDIO], ['github', 'plugin:acme:docs']))}`;
    assert.deepStrictEqual(C.blockDisabled(text), ['github', 'plugin:acme:docs']);
    assert.deepStrictEqual(C.blockDisabled('[mcp_servers.mine]\nenabled = false\n'), []);
    assert.deepStrictEqual(C.blockDisabled(`${C.BEGIN}\n[mcp_servers.a]\nenabled = false\n`), []);
  });
}

console.log('\nthe block in the owner\'s file');
{
  const w = wanted([STDIO], ['github']);
  it('no file, nothing to render: none made', () => assert.deepStrictEqual(render(null, wanted([])), { body: null, remove: false, changed: false, taken: [], takenOff: [] }));
  it('no file: one with only the block', () => {
    const r = render(null, w);
    assert.strictEqual(r.body, BLOCK(w));
    assert.strictEqual(r.changed, true);
  });
  const owner = 'model = "o3"\n\n[mcp_servers.notes]\ncommand = "notes-mcp"\n';
  const added = render(owner, w);
  it('the owner\'s file: the block added at the end after a blank line, the bytes before as they were', () => {
    assert.ok(added.body.startsWith(owner));
    assert.strictEqual(added.body, `${owner}\n${BLOCK(w)}`);
  });
  it('rendered again: nothing changes', () => assert.deepStrictEqual(render(added.body, w), { body: added.body, remove: false, changed: false, taken: [], takenOff: [] }));
  const edited = `${added.body}\n[profiles.fast]\nmodel = "o4-mini"\n`;
  it('the block replaced in place, the owner\'s text after it as it was', () => {
    const w2 = wanted([HTTP]);
    const r = render(edited, w2);
    assert.strictEqual(r.body, `${owner}\n${BLOCK(w2)}\n[profiles.fast]\nmodel = "o4-mini"\n`);
  });
  it('nothing left to render: the block goes, and the blank line it was added after', () => {
    const r = render(added.body, wanted([]));
    assert.strictEqual(r.body, owner);
    assert.strictEqual(r.remove, false);
  });
  it('the block was all of the file: the file goes', () => assert.deepStrictEqual(render(BLOCK(w), wanted([])), { body: null, remove: true, changed: true, taken: [], takenOff: [] }));
  it('a file without the block and nothing to render: left alone', () => assert.deepStrictEqual(render(owner, wanted([])), { body: null, remove: false, changed: false, taken: [], takenOff: [] }));
  it('CRLF: the block written with CRLF too, the owner\'s lines as they were', () => {
    const crlf = owner.replace(/\n/g, '\r\n');
    const r = render(crlf, w);
    assert.ok(r.body.startsWith(crlf));
    assert.ok(!/[^\r]\n/.test(r.body), JSON.stringify(r.body));
    assert.deepStrictEqual(render(r.body, w).changed, false);
    assert.strictEqual(render(r.body, wanted([])).body, crlf);
  });
  it('a last line without its newline gets one before the block, and the block ends without one', () => {
    assert.strictEqual(render('model = "o3"', w).body, `model = "o3"\n\n${BLOCK(w).slice(0, -1)}`);
  });
  it('a file without a final newline: rendered again it stays, the block out gives its exact bytes back, LF and CRLF', () => {
    for (const text of ['model = "o3"', 'model = "o3"\r\n[x]\r\ny = 1', 'model = "o3"\n']) {
      const r = render(text, w);
      assert.strictEqual(render(r.body, w).changed, false, JSON.stringify(text));
      const other = render(r.body, wanted([HTTP]));
      assert.strictEqual(render(other.body, wanted([])).body, text, JSON.stringify(text));
    }
  });
  it('half a block, or two: refused when there is something to render, left alone otherwise', () => {
    for (const text of [`${owner}# wsg:mcp\n`, `${owner}# /wsg:mcp\n`, `${BLOCK(w)}${BLOCK(w)}`, '# /wsg:mcp\n# wsg:mcp\n']) {
      assert.throws(() => render(text, w), /has half of wsg's block, or two/);
      assert.deepStrictEqual(render(text, wanted([])), { body: null, remove: false, changed: false, taken: [], takenOff: [] });
    }
  });
  it('a name the owner\'s part opens: left out of the block, said in taken (a server) or takenOff (a disabled one)', () => {
    const mine = '[mcp_servers.shopdb]\ncommand = "mine"\n';
    const r = render(mine, w);
    assert.deepStrictEqual([r.taken, r.takenOff], [['shopdb'], []]);
    assert.strictEqual(r.body, `${mine}\n${BLOCK(wanted([], ['github']))}`);
    const off = render('[mcp_servers.github]\nenabled = false\n', w);
    assert.deepStrictEqual([off.taken, off.takenOff], [[], ['github']]);
    assert.deepStrictEqual(render('[mcp_servers]\nshopdb = { command = "x" }\n', w).taken, ['shopdb']);
  });
  const DB = { name: 'db', transport: 'stdio', command: 'srv', args: [], env: [{ name: 'A', value: '1' }], agents: ['claude', 'codex'] };
  const DBV = { ...DB, env: [{ name: 'A' }] };
  const cases = [
    ['c1: [mcp_servers.db.env] with a key, the block writes a literal env', '[mcp_servers.db.env]\nB = "2"\n', DB, true],
    ['c4: mcp_servers.db.env.B at the top', 'mcp_servers.db.env.B = "2"\n', DBV, true],
    ['c5: an empty header [mcp_servers.db]', '[mcp_servers.db]\n', DBV, true],
    ['c6: [mcp_servers] with db.env.B', '[mcp_servers]\ndb.env.B = "2"\n', DBV, true],
    ['c7: mcp_servers.db.tools.x.approval_mode at the top', 'mcp_servers.db.tools.x.approval_mode = "approve"\n', DBV, true],
    ['fine: [mcp_servers.db.env] when the block has env_vars only', '[mcp_servers.db.env]\nB = "2"\n', DBV, false],
    ['fine: a [mcp_servers.db.tools.x] header before the block', '[mcp_servers.db.tools.x]\napproval_mode = "approve"\n', DB, false],
  ];
  for (const [name, mine, srv, out] of cases) {
    it(`${name}: ${out ? 'db left out, said in taken' : 'db kept in the block'}`, () => {
      const r = render(mine, wanted([srv], ['github']));
      assert.deepStrictEqual(r.taken, out ? ['db'] : []);
      if (out) assert.ok(!r.body.slice(mine.length).includes('[mcp_servers.db'), r.body);
      else assert.ok(r.body.slice(mine.length).includes('[mcp_servers.db]'), r.body);
    });
  }
  it('a disabled global by a table the owner opens (an empty header): left out too', () => {
    assert.deepStrictEqual(render('[mcp_servers.github]\n', wanted([DBV], ['github'])).takenOff, ['github']);
  });
  it('the owner\'s sub-table for a server of the block (after it): the block keeps the server', () => {
    const had = render(null, w).body;
    const text = `${had}\n[mcp_servers.shopdb.tools.query]\napproval_mode = "approve"\n`;
    const r = render(text, w);
    assert.deepStrictEqual(r.taken, []);
    assert.strictEqual(r.changed, false);
    assert.ok(C.scan(text).names.has('shopdb'), 'the block\'s own table defines it');
    assert.ok(!C.scan(text, (i) => i < had.split('\n').length - 1).names.has('shopdb'));
  });
  it('every name taken by the owner: no block added, a block there goes', () => {
    const mine = '[mcp_servers.shopdb]\ncommand = "mine"\n[mcp_servers.github]\nenabled = false\n';
    assert.deepStrictEqual(render(mine, w), { body: null, remove: false, changed: false, taken: ['shopdb'], takenOff: ['github'] });
    const had = render(mine.replace('github', 'other'), w).body;
    const r = render(had.replace('[mcp_servers.other]', '[mcp_servers.github]'), w);
    assert.strictEqual(r.body, mine);
  });
  it('an owner\'s empty or blank file keeps its bytes when the block goes; only a file wsg made goes', () => {
    for (const mine of ['', '\n', '  \n\n', '\r\n']) {
      const r = render(mine, w);
      assert.strictEqual(render(r.body, wanted([])).body, mine, JSON.stringify(mine));
      assert.strictEqual(render(r.body, wanted([])).remove, false);
    }
    assert.strictEqual(render(render(null, w).body, wanted([])).remove, true);
  });
  it('the same name inside the block is wsg\'s: no refusal', () => assert.doesNotThrow(() => render(BLOCK(w), w)));
  it('mcp_servers set as one value: refused', () => assert.throws(() => render('mcp_servers = {}\n', w), /sets mcp_servers as one value/));
  it('keys right after the block: refused, when the block is written and when it goes; after a header, fine', () => {
    assert.throws(() => render(`${BLOCK(w)}\nmodel = "o3"\n`, w), /keys right after the # \/wsg:mcp line/);
    assert.throws(() => render(`x = 1\n\n${BLOCK(w)}\nmodel = "o3"\n`, wanted([])), /keys right after the # \/wsg:mcp line/);
    assert.doesNotThrow(() => render(`${BLOCK(w)}\n# mine\n[profiles.x]\nmodel = "o3"\n`, w));
  });
}

(async () => {
  console.log('\nrollback: the .codex directory a run made');
  {
    const G = require(path.join(ROOT, 'lib', 'generate.js'));
    const ws = path.join(tmp, 'ws-rollback');
    fs.mkdirSync(ws);
    const file = { rel: C.CODEX_CONFIG, body: BLOCK(wanted([STDIO])), changed: true, create: true, mkdir: true };
    const run = async (r) => {
      try {
        await G.guarded((txn) => {
          const j = G.journal();
          txn.addRestore(ws, j);
          G.applyRender(ws, { files: [file], pointer: undefined, warnings: [] }, j);
          throw new Error('boom after the write');
        }, 'rolling back');
      } catch (e) {
        r.e = e;
      }
    };
    const r1 = {};
    await run(r1);
    it('a failure after .codex/config.toml was written: rollback done, the file and the directory gone', () => {
      assert.strictEqual(r1.e && r1.e.rollback, 'done');
      assert.ok(!fs.existsSync(path.join(ws, '.codex')));
    });
    fs.mkdirSync(path.join(ws, '.codex'));
    fs.writeFileSync(path.join(ws, '.codex', 'other.toml'), 'x = 1\n');
    const r2 = {};
    await run(r2);
    it('a .codex that was there already stays, with the owner\'s files in it', () => {
      assert.strictEqual(r2.e && r2.e.rollback, 'done');
      assert.ok(!fs.existsSync(path.join(ws, C.CODEX_CONFIG)));
      assert.strictEqual(fs.readFileSync(path.join(ws, '.codex', 'other.toml'), 'utf8'), 'x = 1\n');
    });
    it('a journal whose directory is gone again counts as untouched: rollback none', () => {
      const j = G.journal();
      j.dirs.push(path.join(ws, 'never-made'));
      const txn = G.transaction();
      txn.addRestore(ws, j);
      assert.strictEqual(txn.changed, false);
    });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed === 0 ? `\n${passed} checks passed\n` : `\nfailed: ${failed}, ${passed} passed\n`);
  process.exit(failed === 0 ? 0 : 1);
})();
