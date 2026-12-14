# Working with task workspaces

The workflow after switching to workspaces: one task, one directory, with repositories inside
as git worktrees. Limits on the workspace files themselves are in
[conventions.md](conventions.md).

## Model

**A task is a directory, not a repository.** Claude Code ties session history to the working
directory and auto-memory to the git repository. While work was done from the repo root, a task
spanning two repos got split in half and mixed with everything else ever done in those repos.
A workspace makes the task the working directory, so history, memory, rules and notes belong to it.

```
$WS_ROOT/<slug>/
├── CLAUDE.md          Claude entry point: imports + Claude specifics
├── AGENTS.md          task rules; the only source for Codex
├── README.md          task card: problem, sources, links, how to launch
├── notes.md           current context, code map, open questions
├── checklist.md       the Definition of done as checkboxes (a task, wsg 0.8+)
├── SETUP.md           how to run the setup again
├── mr-target-branch.txt
├── repo -> <main repository: the first worktree, else the first git source>
├── <repo>/            git worktree on the task branch
├── .claude/{settings.json, wsg.json, rules/<repo>.md, skills/wsg-setup/}
├── .claude-memory/    auto-memory for this task only
└── .learnings/        lessons and failures of this task
```

The main checkouts stop being working copies: keep them on the target branch and
branch worktrees off them. All work happens in workspaces.

## Starting a task

```bash
wsg new dpop-auth
```

`wsg new` creates the skeleton — `AGENTS.md` with `FILL IN` headings, no repositories yet — and
starts the agent in it with `/wsg-setup` (`--no-launch` prints the command instead). From any
Claude Code session the same is "make me a workspace for …", once `wsg install-skills` has run.

The agent leads the dialogue, following [setup-guide.md](setup-guide.md). Give substantive answers
to two questions; the rest is mechanics:

- **Why** — what problem we're solving: this defines what's in scope. Until it is written,
  `wsg check` warns that setup is not finished.
- **Invariants** — deliberate decisions that look like violations of the repo's rules. Without them
  the agent and the reviewer subagent will "fix" them. Can be filled in later.

For each repository the agent looks first — branch naming, `origin/HEAD`, package scripts and CI,
`wsg add <repo> --dry-run` for files outside git and `node_modules` — then proposes the mode,
branch, base, target and verification command, and after your "ok" runs `wsg add`. It copies
untracked files (`.env`, certificates) and clones `node_modules` via APFS copy-on-write.

`--link` is for repos the task reads, or heavy ones that don't need their own branch: attached via
a symlink to the shared checkout and added to `additionalDirectories`. That changes
`settings.json`, which a running session doesn't reread: `wsg add` says when to restart.

The dialogue ends with `wsg check` and an updated `notes.md`. `/wsg-setup` can be run again to
attach another repository or fill gaps; any other agent is pointed at `SETUP.md`.

## Day to day

```bash
ws                 list workspaces: sessions, branches, state
ws dpop-auth       go there and open a session (resumes the previous one)
ws dpop            an unambiguous prefix is enough
ws dpop --cd       just go there
ws dpop --new      start a new session
ws dpop --codex    launch codex with the right --add-dir
```

The list shows what's easy to miss:

```
  dpop-auth          task    · sessions: 1
      api: alice/task/oauth-refresh/PROJ-412
      web: main * (shared checkout)
      web-wt: detached HEAD @ 3f9c1ab
```

`*` means uncommitted changes. Shown in red: `detached HEAD` and `REBASE IN PROGRESS`.
`(shared checkout)` means the branch doesn't belong to this task; switching it is risky for neighbors.

**Launch sessions only from the workspace root.** From a nested repo, the worktree becomes the project:
the task's settings, rules and memory won't load, and history goes to the repository's store.

## Task work cycle

Run `wsg stage get . --provider claude --json` (or `--provider codex`) before each stage.
A task overrides its project, then global settings and built-in defaults. The built-in Claude
families are Fable for specs, plans and reviews, Opus for implementation, and Haiku for short text.
Codex uses Astra for specs, plans, implementation and reviews. Configure its cheap description model
before delegating descriptions, summaries or commit text. The agent chooses the reasoning level by default.

1. Read the ticket and code. For a spec task (`wsg new --spec`), have the owner approve
   `spec.md` first, then build `checklist.md` from its acceptance criteria.
2. Write a self-contained `plan.md` in the task directory and show it to the owner.
3. After approval, start a fresh executor session in the task directory with the configured agent
   and explicit model. Pass the plan file. The executor returns mismatches to the planner.
   The terminal planner may complete a one-step task itself. If it cannot start the configured
   provider, give the owner the required session and the plan path.
4. Self-review, then start an independent review in a fresh session with the plan and the
   actual changes, including uncommitted files.
5. Tick checklist items with evidence and show the owner the remaining items.

## Team

For a feature, `wsg team fullstack` adds roles (`pm`, `designer`, `frontend`, `backend`, `devops`,
`reviewer`) and their workflow. The stages, the handback of the read-only roles and who writes which
file are in the workspace's own `team/workflow.md`; in Claude Code, `/wsg-feature <what to build>`
runs it with the main session as the tech lead. The cycle above still holds: the team only splits
its steps between roles. See the README's Team section for what a team does not isolate.

## Git

Branches and commits follow the repository's conventions; agree on new names in advance.

Each repository may have its own: branch naming, commit message format, target branch, where the
MR/PR template lives. Write them into that repository's rule, `.claude/rules/<repo>.md` — it is
loaded when the agent works with the repo's files, so two repositories with different conventions
don't clash in one file for the whole workspace.

Common ground: the commit body says why, not what. No `Co-Authored-By` or "Generated with" trailers.
Push and MR come after the owner's "ok" on the commits: the agent shows the MR text, then pushes
the task branch and opens the MR. Claude Code asks before every `git push` (`.claude/settings.json`).

The same repository can be kept in several worktrees on different branches — that's the whole point.
You just can't check out the same branch in two worktrees at once.

## Verification

Every task's `AGENTS.md` must have a "Verification" section with a command that yields pass/fail.
Without it, "looks done" is the only signal, and you end up being the validator.

Capture the baseline check on a clean branch **before** the first edit and record it in `notes.md`:
otherwise you can't tell what the rebase broke from what was already red.

```bash
# pnpm monorepo
pnpm -C <repo> --filter <package> typecheck
pnpm -C <repo> test -- --testPathPattern "<Area>"

# repository with its own build wrapper: only through its commands, not raw tsc/eslint/jest,
# and the full log to a file, otherwise the pipe masks the exit code
<build-tool> typecheck <project> > .cache/logs/typecheck.log 2>&1
```

If a repository has its own build wrapper, raw `tsc`/`eslint`/`jest` bypass its environment settings
and caches — use its commands. Output to a file: a pipe masks the exit code and truncates errors.

## When something fails

| Symptom | Cause | Fix |
|---|---|---|
| Push hook complains about the branch name even though it's correct | detached HEAD: the hook reads `git rev-parse --abbrev-ref HEAD` and gets `HEAD` | `git checkout <branch>`; the branch and HEAD are usually on the same commit, nothing is lost |
| A git hook fails on commit or push in a worktree | the hook runs the package manager, and the worktree has no `node_modules` | install in the worktree, or clone `node_modules` from the main checkout (`cp -Rc` on APFS) |
| Dev server or e2e won't start in a worktree | `.env` and certificates are in `.gitignore`, git doesn't carry them over | `cp -p <main checkout>/{.env,*.pem} .` |
| `node_modules` seems to eat the disk | on APFS `du` overstates: it doesn't see copy-on-write | measure by the `df -k` difference; 2 GB per `du` actually cost 74 MB |
| Rule `.claude/rules/<repo>.md` doesn't fire | globs are resolved against the cwd; the repo is attached via a symlink pointing outside | access it through `./<repo>/…` or drop `paths:` from the frontmatter |

General rule: a worktree inherits the repository's hooks and config, but not the working environment.
When debugging a failure, first check which ignored files are missing there.

## Maintenance

```bash
wsg check <slug>              # file limits, imports, symlinks, budget, setup
```

Run it periodically, not just after creation: files grow, and the check will catch when
`CLAUDE.md` exceeds 200 lines or `AGENTS.md` approaches 32 KiB — the Codex chain ceiling.

Move a task into an epic, between epics or out of one only with `wsg move` (`--dry-run` first): a
directory moved by hand breaks its worktrees' links with their repositories and points its memory at
the old place (`wsg check` warns about the latter).

```bash
wsg move <task> --epic <epic>       # --new-epic makes it; --out takes the task out of its epic
```

A task that grew into an epic becomes one in place, in the same folder (`--dry-run` first):

```bash
wsg promote <task>                  # notes, memory, rules and links stay; the epic's files are added
```

A task made by wsg 0.1 (no `.claude/wsg.json`: `wsg add` and the other commands refuse it) comes to
the current format in place, its worktrees on their branches (`--dry-run` first):

```bash
wsg upgrade <task>                  # notes, memory, rules, worktrees and links stay; the state and blocks are added
```

Delete a workspace only through git, otherwise admin entries are left behind:

```bash
git -C <main checkout> worktree remove $WS_ROOT/<slug>/<repo>
git -C <main checkout> worktree prune     # if you did delete it by hand
rm -rf $WS_ROOT/<slug>
```

**Stash is shared across all worktrees.** A bare `git stash` in one and `pop` in another pulls out someone else's work.
Prefer a temporary WIP commit; if you do stash, use `git stash push -m "<tag>"` and `apply` a specific entry.

Watch free disk space: on APFS, once usage nears 97%, copy-on-write stops helping and
each new worktree gets more expensive. Clean up package manager caches (`pnpm store prune`,
`yarn cache clean`) and build output in old worktrees.

## Where things live

| | |
|---|---|
| generator and validator | `wsg` |
| navigation and list | `shell/wsg.zsh`, `ws` function |
| file limits | `docs/conventions.md` |
| lessons across tasks | your personal log outside the workspaces |
| lessons of a single task | `<workspace>/.learnings/` |
