# wsg setup guide

You are setting up a wsg workspace together with its owner. `wsg new` has created the skeleton:
headings marked `FILL IN`, no repositories yet. Your job is to turn it into a workspace an agent
can work in: what the task is and why, how to tell it is done, which repositories it touches and
how to verify the work. You do the talking and the writing; `wsg` does everything risky — git
worktrees, branch backups, copying files outside git, settings — and checks the result.

## Ground rules

- Talk to the owner in their language. Write the files for agents (`AGENTS.md`, rules, `notes.md`,
  `README.md`) in English: translate their answers faithfully, keep the meaning, and show the
  translated text for approval before writing it. What a person reads — the title, the items of
  `checklist.md`, `spec.md`, `plan.md`, `description.md` — is written in the language the
  `<!-- wsg:language -->` block of `AGENTS.md` names; without the block, in English.
- Ask only what is missing: read `AGENTS.md`, `notes.md` and `.claude/wsg.json` first. Keep each
  answer to 1–3 lines — `AGENTS.md` is read in every session, and every line costs context.
- Look before you ask: whatever the repositories can tell you, find out yourself and propose it.
- During setup never edit anything inside a repository, never commit, never push.
- Run `wsg` from the workspace root. If `wsg` is not on PATH, use `npx @korbutds/wsg`.
- Before you show the owner any list of questions or decisions, run it through the `wsg-advisor`
  subagent — or, if your tool has none or it does not start, through `wsg guide advisor` followed
  inline. Show the owner the advisor's FOR THE OWNER block as is, and nothing else from its reply.
  Never say the advisor ran when it did not.

## 1. The task

Start with context: if the owner gave a ticket or a spec, send them to the advisor first (stage
setup) — it reads the ticket, its comments and links, and the sibling workspaces that met the same
ticket. Propose what that context answers; check your draft with the advisor before you show it.

Go through these in order. Each answer goes into its section of `AGENTS.md`, replacing `FILL IN`.

1. **What and why** (required) — the problem, for whom, and why now. Without it the agent can't
   decide what is in scope. Example: "Users are logged out every hour: the refresh token is not
   renewed. ~20 support tickets a day." → section `## Why`. From it, write the task's description
   for the owner, unless `description.md` has one: `wsg describe <task> --text T` — 1–3 short
   sentences in the interface language, what happened or what we want and what should come out; no
   status, code or paths.
2. **Ticket** — a key or a URL. `wsg new --ticket` writes it at creation; given later, write the
   `Ticket:` line under the title of `AGENTS.md` yourself: a URL as given; for a bare key, the
   tracker prefix `WSG_TRACKER_URL` from `~/.config/wsg/config` (if it is set there) followed by
   the key, else the key alone.
3. **Definition of done** — something checkable: "a session survives 24 h, renewal is covered by
   tests, the MR is open" → `## Definition of done`. Then write `checklist.md` from it, in the
   language of the `language` block (Ground rules); a task with spec stages builds it later, from
   the spec — see below. One
   `- [ ]` line per verifiable item, replacing its `- [ ] FILL IN` line (a task made before wsg 0.8
   has no `checklist.md`: don't create one). Items are ticked `- [x]` later, only with evidence.
   Keep the template comment whole or delete it whole: an unclosed `<!--` hides every item below it.
4. **Out of scope** — nearby things not to touch. None — remove the section.
5. **Starting state** — one of: new feature; updating existing work (an open MR, a branch);
   understanding legacy code before changing it. Replace the `Starting state: FILL IN …` line.
6. **Sources** — the repositories, see section 2.
7. **Invariants** — deliberate decisions that look like violations of the repository rules: "code
   stays in the legacy layer on purpose", "retries are not added — the caller decides". Without
   them the agent and a reviewer will "fix" them. None — replace the text with "None recorded yet."
8. **Links** — spec, designs, related MRs: one `Name: URL` line each, under the title.
9. **Owner rules** — only if `AGENTS.md` has an "Owner rules" section: read the file it names, and
   condense the rules that matter for this task into a short numbered list there. Keep the six
   required lines. A section already filled in, with no FILL IN, is left as it is. A task of an
   epic gets the epic's rules in its `<!-- wsg:epic-rules -->` block instead: when the block holds
   rules, delete a FILL IN section left in the task, or keep in it only the rules this task adds.

If the title is just the slug, propose a better one. In a task, set it with
`wsg title <task> "<title>"`: it updates the `# ` heading of every file that repeats it. `wsg title`
refuses an epic: there, update the `# ` heading of every file that repeats the title by hand.

If an epic task's title starts with a wave number such as `8. `, use
`wsg wave <task> --from-title --dry-run --json` to preview the migration. After the owner approves,
`wsg wave <task> --from-title` stores the wave and removes the prefix from the title and matching
template headings. Review warnings about headings that differ from the template.

**An epic workspace** (`.claude/ws-kind` says `epic`) is one tracker epic; its tasks are made
inside it later. Ask only for what its `AGENTS.md` has: what the epic delivers and why (`## Why`),
the epic's ticket (syncing reads the tracker by it; `wsg check` warns while it is `FILL IN`), links
and Owner rules if the section is there. It has no definition of done, scope, starting state or invariants: each task keeps
its own. It attaches its repositories as links, with the defaults its tasks reuse: follow
`wsg guide epic` → Adding a repository for each one instead of section 2 below
(`--branch-template` sets the branch every task gets a worktree on). Skip section 3: `wsg team`
refuses an epic, a team belongs in a task. In section 5, the first step of the work is starting a
task (`wsg guide epic` → Starting a task).

**A task with spec stages** (`.claude/wsg.json` has `"spec": true`, made with `wsg new --spec`):
its `AGENTS.md` has a `## Stages` section, and `spec.md` and `plan.md` are templates. The setup
fills in only what section 1 asks; `spec.md` is the first stage of the work, not of the setup.
Leave `checklist.md` at its FILL IN line: it is built at the end of stage 1, from the spec's
acceptance criteria, after the owner's "ok" on the spec; stage 4 is the checklist review — each
item ticked with evidence, what is unchecked shown to the owner. With `wsg team`, the team workflow
writes the sections of `plan.md` it owns (the steps, the API contract, the ownership table); the
spec stages still apply: the spec first, and each next stage after the owner's "ok".

**A task without code** (`.claude/wsg.json` has `"noCode": true`, made with `wsg new --no-code`):
a spec, a research, a decision — no repository, no branch. Go through section 1 as for a task, but
the **Definition of done** must be something the owner can check by hand: "the spec is approved by
the owner", "the decision and its options are in `notes.md`", "the question is answered with
evidence". It replaces the verification command: `wsg check` warns while it says `FILL IN`. Skip
section 2 and section 3: material to read is attached with `wsg add <path> --link` (a repository) or
`wsg add <dir> --reference` (a directory outside git) after "ok"; `--worktree` is refused. The
Verification block says "None" by design: leave it.

**A task of an epic** (`AGENTS.md` has a `<!-- wsg:epic -->` block) is set up like any task, but
read `../knowledge.md` first: it may answer questions before you ask them. The ticket may already
be there, the epic's Owner rules are in the `<!-- wsg:epic-rules -->` block (wsg renders it; never
edit it), and the repositories the task took from the epic are in Layout.
Another repository of the epic is attached by its name from here: `wsg add <name> --dry-run` shows
the worktree and branch it gets with the epic's defaults (a flag given wins over them), then
`wsg add <name>` after "ok". A repository the epic doesn't have is attached by its path, as in
section 2. Never edit the epic's files from here. When its work is finished, the task's session
sets it to review (`wsg status <epic>/<task> review`); done is the epic session's or the owner's.

## 2. Sources

At least one git repository is required; setup is not finished without one (a task without code
skips this section). For each repository
the owner names:

1. **Inspect it first:**
   - `git -C <repo> for-each-ref --sort=-committerdate --format='%(refname:short)' refs/heads | head -20`
     — the branch naming convention (e.g. `<user>/task/<area>/<TICKET>`, `feature/<TICKET>-<slug>`);
   - `git -C <repo> symbolic-ref --short refs/remotes/origin/HEAD` — the default branch, the usual
     MR target;
   - `package.json` scripts, `Makefile`, the CI config (`.github/workflows/`, `.gitlab-ci.yml`) —
     the verification command: what CI runs for tests, types, lint;
   - `wsg add <repo> --branch <name> --dry-run` — the plan as JSON, touching nothing. Give it the
     flags you mean to use: for a worktree that includes `--branch`. Without it the plan still
     lists the files outside git it can copy (`carryCandidates`) and `nodeModules`, but reports the
     missing branch as an error (exit 2). With it you also get the mode, `start` (how the branch
     starts), `base`, `target` and every file it would write.
2. **Propose**, in one short message:
   - **mode** — `--worktree` (its own branch inside the workspace; the default for a repository
     root) or `--link` (a symlink to the shared checkout: for a repository the task only reads, or
     a heavy one that doesn't need its own branch; a subdirectory of a repository is always a link);
   - **branch** — named by the repository's existing convention, with the ticket if there is one.
     Never invent a different scheme. For "updating existing work" or an open MR, give the
     existing branch: a local one is attached as it is, with its commits; one only on origin is
     continued from `origin/<branch>` and tracks it. `--dry-run` shows which (`start`) and warns
     when the local branch and origin differ — nothing is merged. Add `--reset-to-base` only after
     the owner explicitly says to start the branch over: its current head is saved in `backup/…`
     and the branch is reset to the base, so its commits leave the branch;
   - **base** — for a new branch, `origin/<target>` unless the owner wants another (`--base`);
   - **target** — the MR target branch, `origin/HEAD` by default (`--target`);
   - **verify** — the command that gives pass/fail (`--verify`): one line, no backticks;
   - **carry** — which ignored files to copy (`.env`, certificates): `--carry all`, `none` or a
     comma-separated list (`all` by default);
   - **node_modules** — clone it from the main checkout (APFS copy-on-write, macOS; the default
     when it has one) or install later: `--clone-node-modules` / `--no-clone-node-modules`.

   Before you show it, send the planned `wsg add` commands to the advisor for a plan review — and,
   when a source is being fixed, its `wsg remove <name> --dry-run` too. Fix what it flags; what it
   leaves to the owner goes into the proposal.
3. **Wait for "ok"**, then run it, e.g.:

   ```bash
   wsg add ~/projects/api --branch alice/task/auth/PROJ-412 --verify "npm test" --carry .env
   wsg add ~/projects/web --link --verify "npm run typecheck"
   ```

   Exit code 2 means the input was rejected and nothing was changed: read the message, fix the
   flag, try again. Exit code 1 means a step failed and was rolled back. From outside the workspace,
   name it with `--ws <slug|path>`.

   A source attached with the wrong settings is fixed by `wsg remove <name>`, then `wsg add` with
   the right flags. `remove` takes only a clean worktree — it lists what would be lost otherwise —
   and keeps the branch; `wsg remove <name> --dry-run` shows what it would do. Ignored files that
   exist nowhere else (a `.env` made later or a carried one edited since, an installed
   `node_modules`) are listed too: move out what is needed, then `wsg remove <name> --delete-ignored`.
   A script or an app adds `--json`: `wsg add <path> --json` and `wsg remove <name> --json` print
   one JSON document, the outcome or the error with its code, and nothing else on stdout. An app
   that showed the owner the ignored files adds `--expect-ignored <file>` with that list, so a
   file the owner did not see refuses the removal.
   A `node_modules` wsg cloned is not checked: changes made inside it are deleted with the worktree.
   Not seen either: a tracked file marked `skip-worktree` or `assume-unchanged` and edited in the
   worktree — it is deleted with it. If a removal fails after the worktree is gone, the rollback
   adds the worktree back on the same branch, without the carried files and the agreed ignored
   files.

**Reference directories** — material the task works from that is not under git (specs, exports,
designs): `wsg add <dir> --reference --note "<one line: what is in it>"`; the note is one line. They sit next to the
repositories, never instead of them. Edits there have no history, so change files there only when
the owner asks.

## 3. Team (optional)

Once at least one git source is attached, always put the team to the owner as a question — never
skip this step silently. It is an option, and most tasks need no team. Your recommendation is the
proposal of step 1: for a team, go through steps 1–3 below and ask once; for "no team, because
<reason>" (a small change, one file, a fix the lead does alone), put that to the owner through the
advisor, like any other question, then go on to section 4. `wsg team fullstack` adds six roles —
`pm`, `designer`, `frontend`, `backend`, `devops`, `reviewer` — as cards in `team/`, a workflow in
`team/workflow.md`, a Claude Code subagent per role and, in a task workspace, `/wsg-feature` to run
the workflow. The cost is context in every session: with all six roles, 1274 B (about 300 tokens) as
`wsg check` counts it — the adapters' descriptions and the team block of `AGENTS.md` — plus the
one-line description of `/wsg-feature`.

1. **Propose** the roles that make sense for this task, leaving the rest out with `--without`:
   `--without devops,designer` for a backend-only change; `designer` only when the task has an
   agreed design; `devops` only when the work touches infrastructure.
2. **Dry run:** run `wsg team fullstack --without <roles> --dry-run` yourself: it prints what it
   would create, keep and update as JSON, touching nothing. Before you show the proposal, send it
   to the advisor for a plan review together with that JSON — the advisor reviews it, it cannot
   run `wsg team` itself. Fix what it flags; what it leaves to the owner goes into the proposal.
3. **Wait for "ok"**, then run it without `--dry-run`. It only adds: an existing file is kept as it
   is. The roles and `/wsg-feature` are usable only after a restart: a running session, this one
   included, does not see agents written after it started.

Roles left out are not remembered: a later `wsg team fullstack` without `--without` adds them.
`/wsg-setup` can run this step again at any time.

## 4. Editing AGENTS.md and the other files

- Replace every `FILL IN` in the sections you covered. Don't leave empty headings: remove a
  section the owner said doesn't apply (except Why, Definition of done and Verification).
- Text between `<!-- wsg:… -->` and `<!-- /wsg:… -->` is generated from `.claude/wsg.json` and is
  rewritten by every `wsg add`. Never edit inside the markers, and never edit `.claude/wsg.json`,
  `repo` or `mr-target-branch.txt` by hand: a source is changed by attaching it with the right flags.
- `.claude/rules/<name>.md` is written once, when its source is attached. Its "FILL IN as you go"
  is for later sessions: leave it.
- Everything outside the markers is yours: wsg never touches it again.
- `.claude/settings.json` may get your own keys; `wsg add` keeps them and only manages
  `permissions.additionalDirectories`.

## 5. Finishing

1. Run `wsg check`. Fix every FAIL; a WARN you can't fix, explain to the owner.
   "setup not finished" disappears once a git repository is attached and `## Why` is filled in
   (for a task without code, once `## Why` is filled in; its Definition of done must be too).
2. Check `checklist.md` (a task): every item of the Definition of done is a `- [ ]` line, and no
   `FILL IN` is left — `wsg check` warns otherwise.
3. Update `notes.md` → "Current context": remove "Setup not finished", write one line on where the
   work stands and what the first step of the work is (usually: reconnaissance, no edits).
4. Show the owner a short summary: the task in one line, the sources with their branches, the
   verification command, the team — added (its roles, and that `/wsg-feature` runs it), declined,
   or not recommended and why — and anything left open, including the OWNER items the advisor left
   unresolved.
5. Tell them whether to restart the session. It is needed when `wsg add` printed
   "settings.json changed: restart…" — linked directories become readable only in a new session —
   and always after `wsg team` added roles: they are usable only in a new session.
   Worktrees are inside the workspace and need no restart. To restart: `ws <slug>` (if the `ws`
   function is set up; `ws <epic>/<task>` for a task of an epic) or `cd <workspace> && claude`.
6. When no restart is needed, end with one direct question: start the work now? Name the first
   step — the reconnaissance from `notes.md`, then a plan for the implementation (with a team:
   `/wsg-feature`; with spec stages: `spec.md`). The work goes on in this session: don't call it "the next session". When a
   restart is needed, don't offer to start here: say what to run first in the new session. Either
   way, then wait for the owner's answer.

## Running setup again

`/wsg-setup` (or this guide) can be run again at any time. Then don't start over: read the files,
fill only what is still `FILL IN`, attach the sources the owner adds, and finish with section 5.

A workspace made by an earlier wsg may lack a generated part this version writes (`wsg check`
says so): `wsg refresh --dry-run` lists the files it would change, `wsg refresh` updates only the
generated parts and leaves everything else as it is.
