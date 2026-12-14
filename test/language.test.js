'use strict';

// The task's language (lib/generate.js taskLang, lib/templates.js languageLines): the files for agents
// stay English; the headings of checklist.md, spec.md and plan.md and the language block of AGENTS.md
// follow the language the task was made in. Every command runs in a child process with its own HOME,
// WS_ROOT and config. Nothing here needs the network or a real agent.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const i18n = require(path.join(ROOT, 'lib', 'i18n'));
const W = require(path.join(ROOT, 'lib', 'workspace.js'));
const G = require(path.join(ROOT, 'lib', 'generate.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsg-language-')));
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
const wsg = (args, { cwd = tmp, lang = 'en' } = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...ENV, WSG_LANG: lang }, maxBuffer: 1 << 28 });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};
const make = (slug, args = [], lang = 'en') => {
  const r = wsg(['new', slug, ...args, '--no-launch'], { lang });
  assert.strictEqual(r.code, 0, r.all);
  return path.join(wsRoot, slug);
};
const stateFile = (ws) => path.join(ws, '.claude', 'wsg.json');
const readState = (ws) => JSON.parse(fs.readFileSync(stateFile(ws), 'utf8'));
const writeState = (ws, state) => fs.writeFileSync(stateFile(ws), `${JSON.stringify(state, null, 2)}\n`);
const read = (ws, rel) => fs.readFileSync(path.join(ws, rel), 'utf8');
const languageBlock = (text) => (/<!-- wsg:language -->\n([^\n]*)\n<!-- \/wsg:language -->/.exec(text) || [])[1] || null;
const CYRILLIC = /[Ѐ-ӿ]/;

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

// What wsg 0.9.15 wrote for a task titled "Shop cart" with WSG_LANG=en: English stays byte for byte.
const GOLDEN = {
  "spec:checklist.md": "# Checklist: Shop cart\n\n<!-- One `- [ ]` line per verifiable item of the acceptance criteria in spec.md, written once the owner approves the spec (AGENTS.md → Stages).\nTick an item `- [x]` only with evidence: a command and its result, a file and line, a link.\nwsg counts the boxes (wsg list, wsg status) and warns about unchecked ones when the task goes to review or done. -->\n\n- [ ] FILL IN: items from the acceptance criteria of spec.md\n",
  "spec:spec.md": "# Spec: Shop cart\n\n<!-- Stage 1 (AGENTS.md → Stages): written first, shown to the owner; after \"ok\", checklist.md is built from the acceptance criteria and plan.md starts. -->\n\n## Problem\n\nFILL IN: what is wrong or missing, for whom, and why now.\n\n## Behavior\n\nFILL IN: what is true once it is done, from the side of whoever uses the result.\n\n## Edge cases\n\nFILL IN: errors, empty and large inputs, what must not change.\n\n## Acceptance criteria\n\n<!-- one checkable item each: checklist.md is built from these -->\n\nFILL IN\n\n## Out of scope\n\nFILL IN: what this task does not do.\n",
  "spec:plan.md": "# Plan: Shop cart\n\n<!-- Stage 2 (AGENTS.md → Stages): written from the approved spec.md, shown to the owner; code starts after \"ok\". -->\n\n## Steps\n\nFILL IN: the steps, in order, each small enough to review.\n\n## Files\n\nFILL IN: the files each step touches.\n\n## Tests\n\nFILL IN: what proves each acceptance criterion of spec.md.\n\n## Risks\n\nFILL IN: what can break, and how it is checked.\n",
  "nocode:checklist.md": "# Checklist: Shop cart\n\n<!-- One `- [ ]` line per verifiable item of the acceptance criteria in spec.md, written once the owner approves the spec (AGENTS.md → Stages).\nTick an item `- [x]` only with evidence: a command and its result, a file and line, a link.\nwsg counts the boxes (wsg list, wsg status) and warns about unchecked ones when the task goes to review or done. -->\n\n- [ ] FILL IN: items from the acceptance criteria of spec.md\n",
  "nocode:spec.md": "# Spec: Shop cart\n\n<!-- Stage 1 (AGENTS.md → Stages): written first, shown to the owner; after \"ok\", checklist.md is built from the acceptance criteria and plan.md starts. -->\n\n## Problem\n\nFILL IN: what is wrong or missing, for whom, and why now.\n\n## Behavior\n\nFILL IN: what is true once it is done, from the side of whoever uses the result.\n\n## Edge cases\n\nFILL IN: errors, empty and large inputs, what must not change.\n\n## Acceptance criteria\n\n<!-- one checkable item each: checklist.md is built from these -->\n\nFILL IN\n\n## Out of scope\n\nFILL IN: what this task does not do.\n",
  "nocode:plan.md": "# Plan: Shop cart\n\n<!-- Stage 2 (AGENTS.md → Stages): written from the approved spec.md, shown to the owner; the work starts after \"ok\". -->\n\n## Steps\n\nFILL IN: the steps, in order, each small enough for the owner to review.\n\n## Evidence\n\nFILL IN: what shows each acceptance criterion of spec.md is met.\n\n## Risks\n\nFILL IN: what can go wrong, and how it is noticed.\n",
  "plain:checklist.md": "# Checklist: Shop cart\n\n<!-- One `- [ ]` line per verifiable item of the Definition of done in AGENTS.md.\nTick an item `- [x]` only with evidence: a command and its result, a file and line, a link.\nwsg counts the boxes (wsg list, wsg status) and warns about unchecked ones when the task goes to review or done. -->\n\n- [ ] FILL IN: items from the Definition of done\n",
  "plain:plan.md": "# Plan: Shop cart\n\n<!-- Write a self-contained plan for the executor. Work starts after the owner approves this file. -->\n\nFILL IN: steps, files and tests, and risks.\n",
  "nocodeplain:checklist.md": "# Checklist: Shop cart\n\n<!-- One `- [ ]` line per verifiable item of the Definition of done in AGENTS.md.\nTick an item `- [x]` only with evidence: a command and its result, a file and line, a link.\nwsg counts the boxes (wsg list, wsg status) and warns about unchecked ones when the task goes to review or done. -->\n\n- [ ] FILL IN: items from the Definition of done\n",
  "nocodeplain:plan.md": "# Plan: Shop cart\n\n<!-- Write a self-contained plan for the executor. Work starts after the owner approves this file. -->\n\nFILL IN: steps, evidence, and risks.\n",
};

// SHA-256 of the AGENTS.md wsg 0.9.15 wrote for the same tasks (the epic: `wsg new --kind epic`), with
// WSG_LANG=en and no config: the full files would be ~21 KB here. Neither the slug nor a path nor the
// date is in them, only the title. A change to AGENTS.md that is not about the language changes these.
const GOLDEN_AGENTS = {
  spec: '5050b2a69913c92fadc19795a30179fcef5e608ced31ad14c025c008e1b56856',
  nocode: '837750146147dc990bcadb3457e8ee9282b5897e249465ad1184763438e29b89',
  plain: '7218988cb8bb2fe225e3e0ff5524460049516425f5bbc247e4aa0b63198bc530',
  nocodeplain: 'c6cb8a769ecf241d4b2e591ed18b0a6a0c1d103086522cfabd0866cb671da652',
  epic: 'f6010a75f3ac74a04584145f135415aea5af74595b2b02eb218ea374a961f83a',
};
// The one line of AGENTS.md that changed for English: the description block names the interface language.
const DESCRIPTION_NOW = '1–3 short sentences in the interface language (`WSG_LANG`):';
const DESCRIPTION_WAS = "1–3 short sentences in the owner's language:";
// The stage table split "Plan or spec" into a spec row and a plan row when spec became a stage of its own.
const STAGES_NOW = '| Spec | Fable | Astra |\n| Plan | Fable | Astra |';
const STAGES_WAS = '| Plan or spec | Fable | Astra |';
const asBefore = (agents) => {
  assert.strictEqual(agents.split(STAGES_NOW).length, 2);
  return agents.replace(STAGES_NOW, STAGES_WAS);
};
// Not about the language: the Stages section of a task with spec stages says to keep the checklist's
// template comment whole (a task whose cut-short comment hid every item).
const STAGES_HINT = ' Keep the template comment whole or delete it whole: an unclosed `<!--` hides every item below it.';
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

(async () => {
  console.log('the catalog');
  {
    const keys = Object.keys(i18n.catalogs.en).filter((k) => k.startsWith('file.'));
    it('en has the file.* headings', () => assert.strictEqual(keys.length, 13));
    it('every language of the catalog has a name and every file.* key', () => {
      for (const [lang, catalog] of Object.entries(i18n.catalogs)) {
        assert.strictEqual(typeof i18n.names[lang], 'string', lang);
        for (const k of keys) assert.strictEqual(typeof catalog[k], 'string', `${lang} ${k}`);
      }
    });
    it('tIn: the given language, an unknown one is English', () => {
      assert.strictEqual(i18n.tIn('ru', 'file.plan'), 'План');
      assert.strictEqual(i18n.tIn('xx', 'file.plan'), 'Plan');
    });
  }

  console.log('English: as before');
  {
    const variants = { spec: ['--spec'], nocode: ['--spec', '--no-code'], plain: [], nocodeplain: ['--no-code'] };
    for (const [name, args] of Object.entries(variants)) {
      const ws = make(`en-${name}`, [...args, '--title', 'Shop cart']);
      it(`${name}: checklist.md, spec.md and plan.md byte for byte as wsg 0.9.15 wrote them`, () => {
        for (const f of ['checklist.md', 'spec.md', 'plan.md']) {
          const want = GOLDEN[`${name}:${f}`];
          if (want === undefined) assert.ok(!fs.existsSync(path.join(ws, f)), f);
          else assert.strictEqual(read(ws, f), want, f);
        }
      });
      it(`${name}: no language block, the description block names the interface language, lang en`, () => {
        const agents = read(ws, 'AGENTS.md');
        assert.doesNotMatch(agents, /wsg:language/);
        assert.match(agents, /1–3 short sentences in the interface language \(`WSG_LANG`\):/);
        assert.doesNotMatch(agents, /owner's language/);
        assert.strictEqual(readState(ws).lang, 'en');
      });
      it(`${name}: AGENTS.md is what wsg 0.9.15 wrote but for the description line, the stage rows and the Stages hint`, () => {
        const agents = read(ws, 'AGENTS.md');
        assert.strictEqual(agents.split(DESCRIPTION_NOW).length, 2);
        assert.strictEqual(agents.split(STAGES_HINT).length, args.includes('--spec') ? 2 : 1);
        assert.strictEqual(sha256(asBefore(agents).replace(DESCRIPTION_NOW, DESCRIPTION_WAS).replace(STAGES_HINT, '')), GOLDEN_AGENTS[name]);
      });
    }
    const ep = make('en-epic', ['--kind', 'epic', '--title', 'Shop cart']);
    it('an epic: AGENTS.md as wsg 0.9.15 wrote it but for the stage rows, lang en', () => {
      assert.strictEqual(sha256(asBefore(read(ep, 'AGENTS.md'))), GOLDEN_AGENTS.epic);
      assert.strictEqual(readState(ep).lang, 'en');
    });
  }

  console.log('Russian');
  {
    const ws = make('ru-spec', ['--spec'], 'ru');
    it('the headings and sections of spec.md and plan.md are Russian', () => {
      const spec = read(ws, 'spec.md');
      assert.deepStrictEqual(spec.split('\n').filter((l) => l.startsWith('#')),
        ['# Спека: ru-spec', '## Проблема', '## Поведение', '## Крайние случаи', '## Критерии приемки', '## Вне задачи']);
      assert.deepStrictEqual(read(ws, 'plan.md').split('\n').filter((l) => l.startsWith('#')),
        ['# План: ru-spec', '## Шаги', '## Файлы', '## Тесты', '## Риски']);
      assert.strictEqual(read(ws, 'checklist.md').split('\n')[0], '# Чек-лист: ru-spec');
    });
    it('the comments and FILL IN lines stay English', () => {
      for (const f of ['checklist.md', 'spec.md', 'plan.md']) {
        for (const line of read(ws, f).split('\n').filter((l) => !l.startsWith('#'))) assert.doesNotMatch(line, CYRILLIC, `${f}: ${line}`);
      }
    });
    it('AGENTS.md: the language block after the start block, in English, naming Russian', () => {
      const agents = read(ws, 'AGENTS.md');
      const line = languageBlock(agents);
      assert.ok(line, 'no language block');
      assert.match(line, /^What a person reads is written in Russian \(`WSG_LANG` ru\): the task title, the items of `checklist\.md`/);
      assert.match(line, /wsg does not translate: you write the text\.$/);
      assert.doesNotMatch(line, CYRILLIC);
      assert.match(agents, /<!-- \/wsg:start -->\n<!-- wsg:language -->/);
    });
    it('the state keeps ru', () => assert.strictEqual(readState(ws).lang, 'ru'));
    it('wsg check counts FILL IN and the boxes as it does in English', () => {
      const en = make('en-check', ['--spec']);
      const warns = (dir) => wsg(['check', dir]).out.split('\n').filter((l) => /WARN|FAIL/.test(l)).map((l) => l.replace(/en-check|ru-spec/g, 'X'));
      assert.deepStrictEqual(warns(ws), warns(en));
      fs.writeFileSync(path.join(ws, 'checklist.md'), '# Чек-лист: ru-spec\n\n- [x] Корзина хранит товары\n- [ ] Оплата проходит\n');
      assert.deepStrictEqual(W.checklistCounts(read(ws, 'checklist.md')), { done: 1, total: 2 });
      assert.strictEqual(W.checklistOf(ws, readState(ws)).fillIn, false);
    });
    it('a second render changes nothing', () => {
      const files = ['AGENTS.md', '.claude/wsg.json', 'spec.md', 'plan.md'];
      const before = files.map((f) => read(ws, f));
      const r = wsg(['refresh', '--ws', ws], { lang: 'ru' });
      assert.strictEqual(r.code, 0, r.all);
      assert.deepStrictEqual(files.map((f) => read(ws, f)), before);
    });
  }

  console.log('a kept language');
  {
    const ws = make('kept-ru', [], 'ru');
    const before = fs.readFileSync(stateFile(ws), 'utf8');
    const r = wsg(['refresh', '--ws', ws]);
    it('wsg refresh in English leaves the Russian block and the state', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.match(languageBlock(read(ws, 'AGENTS.md')), /written in Russian/);
      assert.strictEqual(fs.readFileSync(stateFile(ws), 'utf8'), before);
    });
  }

  console.log('a task made before the language was kept');
  {
    const old = (slug) => {
      const ws = make(slug);
      const { lang: _lang, ...rest } = readState(ws);
      writeState(ws, rest);
      return ws;
    };
    const ru = old('old-ru');
    const agentsBefore = read(ru, 'AGENTS.md');
    const first = wsg(['refresh', '--ws', ru], { lang: 'ru' });
    it('the first refresh in Russian keeps ru and adds the block, said once', () => {
      assert.strictEqual(first.code, 0, first.all);
      assert.strictEqual(readState(ru).lang, 'ru');
      assert.match(languageBlock(read(ru, 'AGENTS.md')), /written in Russian/);
      const said = i18n.tIn('ru', 'gen.blockAdded', { file: 'AGENTS.md', name: 'language', version: G.NEW_BLOCKS.language });
      assert.strictEqual(first.all.split(said).length, 2, first.all);
      assert.notStrictEqual(read(ru, 'AGENTS.md'), agentsBefore);
    });
    it('the second refresh changes nothing', () => {
      const agents = read(ru, 'AGENTS.md');
      const state = fs.readFileSync(stateFile(ru), 'utf8');
      const second = wsg(['refresh', '--ws', ru], { lang: 'ru' });
      assert.strictEqual(second.code, 0, second.all);
      assert.doesNotMatch(second.all, /wsg:language/);
      assert.strictEqual(read(ru, 'AGENTS.md'), agents);
      assert.strictEqual(fs.readFileSync(stateFile(ru), 'utf8'), state);
    });
    const en = old('old-en');
    const files = ['AGENTS.md', 'CLAUDE.md', 'notes.md', 'checklist.md', 'plan.md'];
    const bodies = files.map((f) => read(en, f));
    const r = wsg(['refresh', '--ws', en]);
    it('in English only the state changes', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(readState(en).lang, 'en');
      assert.deepStrictEqual(files.map((f) => read(en, f)), bodies);
    });
  }

  console.log('an epic');
  {
    const ep = make('shop', ['--kind', 'epic'], 'ru');
    it('the epic keeps ru, its block after the stage-models block', () => {
      assert.strictEqual(readState(ep).lang, 'ru');
      const agents = read(ep, 'AGENTS.md');
      assert.match(languageBlock(agents), /written in Russian/);
      assert.match(agents, /<!-- \/wsg:stage-models -->\n<!-- wsg:language -->/);
    });
    it('a task in it gets its own lang', () => {
      const r = wsg(['new', 'cart', '--epic', 'shop', '--no-code', '--no-launch'], { lang: 'ru' });
      assert.strictEqual(r.code, 0, r.all);
      const task = path.join(ep, 'cart');
      assert.strictEqual(readState(task).lang, 'ru');
      assert.match(languageBlock(read(task, 'AGENTS.md')), /written in Russian/);
    });
    it('a second render of the epic changes nothing', () => {
      const before = read(ep, 'AGENTS.md');
      const r = wsg(['refresh', '--ws', ep], { lang: 'ru' });
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(read(ep, 'AGENTS.md'), before);
    });
  }

  console.log('wsg promote and wsg move --new-epic');
  {
    const p = make('promo', ['--no-code'], 'ru');
    const r = wsg(['promote', 'promo'], { lang: 'ru' });
    it('a promoted task: its epic keeps lang', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(readState(p).kind, 'epic');
      assert.strictEqual(readState(p).lang, 'ru');
    });
    make('lamp', ['--no-code'], 'ru');
    const m = wsg(['move', 'lamp', '--epic', 'lights', '--new-epic'], { lang: 'ru' });
    it('wsg move --new-epic: the new epic has lang', () => {
      assert.strictEqual(m.code, 0, m.all);
      assert.strictEqual(readState(path.join(wsRoot, 'lights')).lang, 'ru');
      assert.strictEqual(readState(path.join(wsRoot, 'lights', 'lamp')).lang, 'ru');
    });
  }

  console.log('a lang wsg does not know');
  {
    const ws = make('junk');
    writeState(ws, { ...readState(ws), lang: 'xx' });
    const r = wsg(['refresh', '--ws', ws], { lang: 'ru' });
    it('a string no catalog has is replaced by the current language', () => {
      assert.strictEqual(r.code, 0, r.all);
      assert.strictEqual(readState(ws).lang, 'ru');
      assert.match(languageBlock(read(ws, 'AGENTS.md')), /written in Russian/);
    });
    it('the state check: lang is a string or nothing', () => {
      assert.ok(!W.stateProblem({ ...readState(ws), lang: 'xx' }));
      assert.ok(!W.stateProblem({ ...readState(ws), lang: undefined }));
      assert.match(W.stateProblem({ ...readState(ws), lang: 7 }), /"lang" must be a language code/);
    });
    writeState(ws, { ...readState(ws), lang: 7 });
    const bad = wsg(['refresh', '--ws', ws]);
    it('a lang that is no string is a state error', () => {
      assert.notStrictEqual(bad.code, 0, bad.all);
      assert.match(bad.all, /"lang" must be a language code/);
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
