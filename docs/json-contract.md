# wsg --json contract

For scripts and apps that drive wsg. With `--json`, a command prints exactly one JSON document on
stdout — the envelope — and nothing else there; stderr carries only diagnostics (a rollback's
messages, a crash's stack). This file describes `schemaVersion` 1, as `lib/json.js` and
`bin/cli.js` produce it.

Commands that take `--json`: `new`, `add`, `remove`, `refresh`, `check`, `list`, `status`, `close`,
`describe`, `wave`, `title`, `codes`, `block`, `unblock`, `start`, `next`, `archive`, `unarchive`, `reorder`,
`hide`, `move`, `promote`, `upgrade`, `context add`, `context note`, `context remove`, `context list`, `mcp add`, `mcp remove`,
`mcp disable`, `mcp enable`, `mcp list`, `memory search`, `stage current`, `studio install`, and `wsg --version --json`. Any other command given `--json` refuses it as an unknown flag, in the
envelope (`invalid_input`). `--json` is read before anything else can refuse, so a flag error, a
settings file that can't be read or an unknown command is an envelope too.

## Rules

- Every key described here is always present. The tables list them in the order wsg prints them
  today, but don't rely on key order: read keys by name. A value that is unknown or does not apply
  is `null`; a list is always a list, possibly empty.
- Dates are UTC dates, `YYYY-MM-DD`: `created`, `closed`, `started`, and the date in a `[done <date>]` marker.
  Near midnight they can differ from the local date.
- Paths are absolute.
- `error.code`, `error.rollback`, `kind`, `mode`, `status` and `level` are stable values to branch
  on. `message`, `details`, `warnings`, `problems` and the text of check items are for people: in the
  UI language (`WSG_LANG`), never to be parsed.
- Exit codes are those of the plain commands: `0` ok, `1` a step failed and was rolled back, check
  found errors, or an internal error, `2` invalid input (nothing was changed), `130` interrupted.
- The plain output of every command, `--dry-run` included, is unchanged by this contract: only
  with `--json` is it an envelope.
- `--json` on `new` never starts the agent.

## Envelope

```json
{"schemaVersion": 1, "wsgVersion": "0.8.1", "ok": true, "command": "close", "dryRun": false,
 "result": {}, "error": null, "warnings": []}
```

| Key | Value |
|---|---|
| `schemaVersion` | `1`. Raised on any breaking change: a key removed or renamed, a meaning or a value changed. New keys may be added without a raise. |
| `wsgVersion` | the wsg that printed it |
| `ok` | `true` when the command did what was asked; `false` with `error` set |
| `command` | the command (`check` for `--check` too); a two-word command is named by both words, separated by one space: `context add`, `context note`, `context remove`, `context list`, `mcp add`, `mcp remove`, `mcp disable`, `mcp enable`, `mcp list`, `studio install`; `null` for an unknown command (`context`, `mcp` or `studio` alone, or with a word it doesn't have, included), a global flag or `--version` |
| `dryRun` | `true` when the command ran with `--dry-run` (a command that has one) |
| `result` | the command's outcome, below; on an error it may still hold the refused plan (a refused `add`, `new`, `remove`, `status`, `close`, a `check` that found errors), else `null` |
| `error` | `null` on success, else the object below |
| `warnings` | text: the command's own warnings, then those printed on the way |

`error`:

| Key | Value |
|---|---|
| `code` | `invalid_input` (exit 2: refused before anything was touched), `busy` (exit 2: another wsg command holds the workspace's lock), `step_failed` (exit 1: a step failed, rolled back), `check_failed` (exit 1: `wsg check` found errors), `interrupted` (exit 130: Ctrl+C, a closed terminal, `kill`), `internal` (exit 1: a crash, an error from outside a step; also a settings file that can't be read and the refusal on Windows, both with `rollback: "none"`) |
| `exitCode` | the process's exit code for that code |
| `message` | text |
| `details` | text: each refusal of a refused plan; the fail lines of a `check_failed` |
| `rollback` | `none` — nothing had been changed; `done` — put back as it was, except `kept` and the files a worktree got copied in (`.env`, `node_modules`) or ignored files deleted with `--delete-ignored`; `incomplete` — a step of the rollback failed, the workspace may be broken; `unknown` — no rollback ran and nothing says whether anything changed |
| `kept` | paths the rollback left as they are, because they were edited during the run |

## Results

### Source

`new`, `add` and `list` describe a source the same way:

| Key | Value |
|---|---|
| `name` | its name in the workspace |
| `mode` | `worktree`, `link` or `reference` (a link outside git, never branched) |
| `path` | the repository or directory; for a link, its target |
| `workspacePath` | where it is in the workspace |
| `branch`, `base` | a worktree's branch and what it started from; `null` for a link |
| `target`, `verify`, `note` | the merge target, the verification command, the note |
| `carry` | the ignored files a worktree got |
| `cloneNm` | whether `node_modules` was cloned into the worktree |
| `from` | `"epic"` for a source a task of an epic took from its epic |
| `task` | in an epic, the defaults its tasks get: `{branch, base, carry, cloneNm}` (`base` `null`: the default); else `null` |

### new

`{workspace, kind, slug, title, epic, ticket, ticketText, code, status, noCode, spec, description, sources, launched}`. `epic` is
the epic's slug or `null`; `ticket` the parsed key, `ticketText` the text as given (a standalone
task keeps its ticket only in `AGENTS.md`, not in its state, so `list` gives it `ticket: null`); `code`
the task's code in its epic, `TASK-NNNN` (see `codes`), as given, or as planned in a dry run (after
the codes the epic's tasks without one get first), `null` outside an epic; `status` is
`"open"` (`null` for an epic); `noCode` is `true` for `--no-code` (a task without a repository:
it takes no source of its epic), else `false`; `spec` is `true` for `--spec` (`spec.md`, `plan.md`
and the Stages section of `AGENTS.md`), else `false`; `description` is the text `--description` gives
the task's `description.md`, normalized as `describe` does (`null` without it; an epic refuses it);
`sources` are the sources taken from the epic, as planned or
attached; `launched` is always `false`. With `--epic` and `--ticket`, the ticket's draft — the
`draft` its item has in `trackerTasks` of the epic, found by the key (an upper-case key, as `ticket` parses it: `acme-12` finds none) — is copied into the new task's
`notes.md` under `## Ticket`, as a blockquote with its comment marks escaped; no section, item or draft is no error and writes no such section, and
a dry run writes nothing. The draft is the tracker's text, never a reason for the translation step.

### add

With `--link`, a symlink of the source's name that already leads to the same directory is registered as it is: not
written, not in `files`, a rule there kept, and `notes` says so; any other entry of that name refuses.
`{workspace, source, files, settingsChanged, backupBranch, notes, plan}`. `files` are the paths
written; `backupBranch` the `backup/…` branch `--reset-to-base` made; `notes` what the plain add
says about the source before it starts. `plan` is `{start, branchExists, remoteBranch,
carryCandidates}` for a dry run or a refusal, `null` once done.

### remove

`{workspace, name, path, mode, branchKept, ignored, files, settingsChanged, ignoredChanged, ignoredStamp}`. `path` is the source's
repository or directory and `mode` how it was attached (as in Source), both `null` for a name the
workspace has no source by; `branchKept` is the worktree's branch, which is never deleted;
`ignored` the ignored files that go with the worktree, as absolute paths; `files` the paths removed
or rewritten (the source in the workspace, its rule, the generated files that change);
`settingsChanged` whether `.claude/settings.json` changes, so a new session is needed;
`ignoredChanged` whether the refusal is because the ignored files are not the ones agreed (below);
`ignoredStamp` a hash of what the `ignored` paths hold now (below), `null` when there are none.

`--expect-ignored FILE` (only with `--delete-ignored`, else `invalid_input`): FILE is
`{ignored, ignoredStamp}` from the result of an earlier `wsg remove --dry-run --json` — the files the
owner was shown (the whole result works too: other keys are not read). The plan's own ignored
files, compared as a set (NFC, each path once), must be exactly those, and `ignoredStamp` equal: any
difference is `invalid_input`, nothing changed, `ignoredChanged` `true`, `ignored` and `ignoredStamp`
the fresh ones, the message listing the files. Equal, only those files, holding what they held, are
agreed to: a file that appears or changes in them before the removal still refuses
(`invalid_input`, `ignoredChanged` `true`, `ignored` and `ignoredStamp` read again). A FILE that does
not read, is not JSON or is not such an object is `invalid_input`; a leading BOM is dropped. A
`node_modules` wsg cloned and carried copies equal to the main checkout are never in `ignored`: they
are deleted with the worktree as before.

**The stamp.** `ignoredStamp`, and `stamp` of each `blockers.ignored` entry of `wsg archive`: sha256
(hex) over the sorted listing of every listed path and everything under it — relative path, type,
size, `mtimeMs` — read with lstat only, symlinks never followed. An ignored directory is one listed
path (`build/`, or `logs/` that holds only ignored files): a file made, edited or deleted anywhere in
it, or a listed file rewritten, gives another stamp, and so does a file put back with its mtime restored (`touch -r`, `cp -p`) or a
copy renamed over it: ctime and inode go into the stamp too, a symlink's target as well. Any activity
in a listed directory — a `.DS_Store`, a file watcher, a dev server writing there — refuses the run
until it stops; each refusal carries the fresh list to show and send back. Something under a listed
path that does not read gives a stamp `unreadable:…` that never repeats: it can't be verified, so
with `--expect-ignored` the run is refused (`invalid_input`, `ignoredChanged` `false`, a message
saying what does not read) until the permissions are fixed. The value is opaque: compare it, send it
back.

### check

`{workspace, kind, summary: {fails, warns}, sections: [{title, items: [{level, text}]}]}`. `kind` is
what `.claude/ws-kind` says, `task` when there is none. A section
is a heading the plain check prints, its items the lines under it: `level` `ok`, `warn`, `fail`, or
`info` for a note. check's warnings are items, not the envelope's `warnings`. Errors found: `ok`
`false`, `check_failed`, exit 1, `result` present.

### list

`{wsgVersion, wsRoot, workspaces}`. Read-only, without git. `workspaces` holds the roots — epics
and tasks in `WS_ROOT` — each epic's tasks in its `tasks`. Each entry:

| Key | Value |
|---|---|
| `slug` | the directory name |
| `kind` | `task`, `epic` (a `process` of wsg 0.8 is listed as `task`); `null` when the state does not read, or for a 0.1 workspace whose `.claude/ws-kind` names no known kind |
| `path` | the workspace, as `WS_ROOT` gives it (a symlinked `WS_ROOT` is kept) |
| `title` | from the state |
| `description` | a task's description for the owner: its `description.md` as text, normalized as `describe` gives it; `null` without the file, for one holding only whitespace, for anything but a task, and for one that is no file of its own (a symlink, a directory), is bigger than 64 KiB (65536 bytes) or can't be read — `problems` says so |
| `ticket` | the key a task of an epic keeps in its state; `null` for anything else, a standalone task with a ticket included (it keeps it only in `AGENTS.md`) |
| `code` | a task of an epic's code, `TASK-NNNN` (see `codes`); `null` without one and for anything else, a task outside an epic included (a code an older wsg left there is ignored) |
| `status` | `open`, `review`, `done`, `archived` for a task — or a value a later wsg wrote, as it is (`problems` says so); `null` for an epic, a 0.1 workspace and one whose state does not read |
| `closed` | the UTC date it was closed, while done; else `null` |
| `archived` | the UTC date `wsg archive` took it, an epic included; else `null` |
| `noCode` | `true` for a task made with `wsg new --no-code` (no repository, no branch: `wsg add` takes `--link` and `--reference` only); `false` for any other workspace whose state reads; `null` for a 0.1 workspace and one whose state does not read |
| `spec` | `true` for a task made with `wsg new --spec`; `false` for any other workspace whose state reads; `null` as for `noCode` |
| `checklist` | a task's `checklist.md` counted: `{done, total}` — checkboxes in `-`, `*`, `+` or `1.` list items at any indent, `[x]` or `[X]` done; lines in HTML comments or fenced code blocks and lines that say FILL IN are not counted. A comment or a fenced block never closed hides the rest of the file: `checklist` stays the count of what is visible, and `problems` names the line it opens on. `null` for a task without the file (made before wsg 0.8: none is added) and for anything but a task |
| `forEpicPending` | for a task of an epic: `true` while `## For the epic` in its `notes.md` has entries (lines outside HTML comments), i.e. not merged into the epic yet; `null` for anything else |
| `created` | the UTC date the workspace was made, from the state |
| `epic` | the epic its state names, or `null` |
| `wave` | a task's wave in its epic's queue (`wsg wave`), 1..9999; `null` without one and for anything but a task of an epic |
| `blocked` | a task's blocked record (`wsg block`): `{date, reason, waits}` — the date it was set, why (`null` when not given), the slugs of the tasks of its epic it waits for (`[]` when none); `null` when not blocked |
| `started` | the date `wsg start` first recorded work on the task, or `null` |
| `stage` | a task's current stage (`wsg stage current`): `spec`, `plan`, `implementation`, `review`, `done` — or a name a later wsg wrote, as it is (`problems` says so); `null` when not set, for a value that is not a non-empty string (`problems` says so), for an epic, a 0.1 workspace and one whose state does not read |
| `waitingFor` | for a task in its epic's queue: the slugs of `blocked.waits` it still waits for — not done (a task archived when it was done counts as done), or no task of the epic (`problems` says so); `[]` for anything else |
| `queue` | for a task in its epic's queue (open and not archived; the epic's `tasks`): `blocked` — a record without waits, lifted only by `wsg unblock`; `waiting` — `waitingFor` is not empty; `started`; `ready`; `next` — the ready ones of the lowest wave that has one, a task without a wave after every wave. `null` for a task in review, done or archived, one whose state does not read, and anything not in an epic's `tasks` |
| `moved` | a task `wsg move` moved: `[{from, to, at}]`, its directory before and after each move, as on disk, and the date, oldest first; else `[]` |
| `legacy` | `true` for a wsg 0.1 workspace (no `.claude/wsg.json`) |
| `problems` | text: why the state does not read, a status this wsg doesn't know, a stage this wsg doesn't know, a source entry that is no source, a task in the wrong place |
| `extraDirs` | the directories a session reads besides its own: the epic's for a task of one, then its link and reference paths |
| `sources` | Source objects; `[]` while archived |
| `archivedSources` | while archived, the Source objects as they were attached, which `wsg unarchive` attaches again; else `[]` |
| `tasks` | an epic's tasks, entries like this one, in the epic's order: the slugs its `taskOrder` names first (`wsg reorder`), the rest by name; `[]` for anything else |
| `trackerTasks` | an epic's tracker tasks: the list items under `## Other tasks` in its `tasks.md` (not in a fenced block), in their order, `[{id, text, draft}]` — `id` the tracker key the item starts with (`ACME-12`, `#12`), or `null` for an item without one; `text` the item's first line, its bullet dropped; `draft` the item's indented sub-lines (the issue's link first, then a few lines of its description, as Syncing writes them), without the indent they share, joined by `\n`, blank lines at the end dropped, `""` for an item without any — not `description`, which is the task's `description.md`. A key hidden by a column-0 `<!-- hidden: KEY -->` comment in the section (`wsg hide`) is left out, even when an item lists it again. A table or other text there gives no items; a `tasks.md` without the section, or none, gives `[]`, as does anything but an epic |

### status and close

`wsg close <task>` is `wsg status <task> done`, with the same result. `wsg status <task>` reads.

`{workspace, task, epic, status, previous, closed, archived, stage, changed, forEpicPending, checklist, sources, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace` | the task, as given (`..` and a trailing `/` resolved); a task directory that is itself a symlink is given as the task it leads to |
| `task` | its directory name |
| `epic` | its epic's slug, or `null` |
| `status`, `previous` | the status after and before; equal when reading |
| `closed` | the UTC date it was closed, `YYYY-MM-DD` as `created`, while done; else `null` |
| `archived` | the date `wsg archive` took it, while archived; else `null`. An archived task reads `archived`; setting any status is `invalid_input` (`wsg unarchive` puts back the one it had), and so is setting `archived`, which only `wsg archive` sets |
| `stage` | the task's stage, as `stage` in list; a status never changes it |
| `changed` | `false` when reading, or setting the status it has (nothing written) |
| `forEpicPending` | as in list |
| `checklist` | as in list: `{done, total}` of the task's `checklist.md`, as it is before the change; `null` without one |
| `sources` | `[{name, mode, branch, dirty, unpushed}]`. Git is asked only on a move to done, and only about worktrees: then `dirty` is the list of changed files as `git status --porcelain` shows them (`[]`: clean) and `unpushed` the number of commits not on the branch's upstream, or without one not on its base. `dirty: null` and `unpushed: null` mean git was not asked, or could not tell |
| `tasksMdUpdated` | whether the epic's `tasks.md` block changed (planned, in a dry run) |

Only `.claude/wsg.json` and the epic's `tasks.md` block are written, in one transaction — and, when a
done task of an epic is reopened, its other generated parts, so it gets what the epic changed while it
was done (its context index, its MCP servers). A render refused at plan time (a broken marker, say) is a
warning and the status is set anyway; a write that fails rolls the whole reopening back (`step_failed`). Uncommitted
or unpushed work, entries left under `## For the epic` and, on a move to review or done, unchecked
items of `checklist.md` ("N of M checklist items unchecked") are warnings, never refusals; so is done
set for a task of an epic from inside its own workspace (a standalone task gets no
such warning: it has no epic session).

### stage current

`wsg stage current <task>` reads a task's current stage; `wsg stage current <task> <stage>` sets it.
The task is named as for `status`. Stages of a task: `spec`, `plan`, `implementation`, `review`,
`done`. The stages of `wsg stage get|set` choose a model: `spec`, `plan`, `implementation` and
`review` are in both lists, `description` is not a task's stage. The stage is kept in the task's
`.claude/wsg.json` as `stage`; a task without it has none.
It is independent of the status: setting one never changes the other.

`{workspace, task, epic, stage, previous, changed}`

| Key | Value |
|---|---|
| `workspace`, `task`, `epic` | as in status |
| `stage`, `previous` | the stage after and before, `null` for none; equal when reading. With `--dry-run` `stage` is the one planned |
| `changed` | whether the state is written (planned, in a dry run); `false` when reading and for the stage it has already (nothing written) |

Refused, `invalid_input`, nothing written: a name that is not one of the five (the list in the
message), an epic and a 0.1 workspace (reading too), a write to an archived task (its stage reads;
archive and unarchive keep it). Only `.claude/wsg.json` changes, under the task's lock (`busy` when
held elsewhere); the epic's `tasks.md` and the text of `wsg list` do not show it. A stage a later wsg
wrote reads as it is, and a value that is not a non-empty string reads as `null`: either is a
warning in `warnings` (on stderr without `--json`), and `wsg check` warns about it. Without `--json`,
reading prints the stage alone, or `not set`; `--dry-run` prints the result as JSON.

### describe

`wsg describe <task>` reads; `--text T`, `--from FILE`, `--from -` (stdin) set, `--clear` removes —
at most one of them, else `invalid_input`. The task is named as for `status`.

`{workspace, task, epic, description, previous, changed, file}`

| Key | Value |
|---|---|
| `workspace`, `task`, `epic` | as in status |
| `description`, `previous` | the text after and before, `null` for none; equal when reading |
| `changed` | whether `description.md` is written or removed (planned, in a dry run); `false` when reading, for the text it has already, and for `--clear` with no file |
| `file` | the task's `description.md`, there or not |

The text is normalized: CRLF read as LF, trimmed, three or more line breaks one blank line. At most
600 characters (code points): longer is `invalid_input`, nothing written; so is a text empty after
normalization (`--clear` removes). Only `description.md` changes, in one transaction: a write that
fails puts it back (`step_failed`). An epic, a 0.1 workspace and any write to an archived task are
`invalid_input`; an archived task's description reads. A `description.md` that is no file of its own,
is bigger than 64 KiB or can't be read refuses a write; reading, it is a warning and `description` is `null`. A write holds
the epic's lock, then the task's: one held elsewhere is `busy`.

### archive

`wsg archive [<task>]`: a task or an epic with its tasks. Everything is checked before the
first change (`wsg unarchive` brings it back); anything that refuses — a worktree with changes, untracked files, edits hidden by
skip-worktree or assume-unchanged, ignored files that exist nowhere else (without
`--delete-ignored`), a detached commit no local branch has, a lock (`git worktree lock`), a
submodule checked out, something in place of a worktree that is not one wsg made (a symlink
included), a render that can't be done, a task of the epic that does not read — is `invalid_input` with `result` present and `rollback` `"none"`, the same document
with `--dry-run` and without. Another wsg command holding the workspace, or one of the epic's tasks,
is `busy`; a dry run takes no lock. Archiving again is a no-op, `changed` `false`. An epic's tasks
are archived first, each in its own transaction, the epic last: a task that fails is rolled back alone
(`step_failed`, its `rollback`), the ones before it stay archived and the message names them; a
run again goes on. Then `result` is `{done, failedTask, reason, ignoredChanged}`: the tasks this run archived, the
task that failed (`null` when the epic itself did, or for a stop signal between two steps —
`interrupted`, `reason` `"interrupted"`), why, and whether it was ignored files that changed after the plan (`--expect-ignored`, or a file appearing with `--delete-ignored`). The record is written before the first removal,
so a run killed half-way leaves a state that says what was there; `wsg archive` again goes on from it.
An epic archived already archives a task in it that is not, and adds it to its cascade. The record
keeps each worktree's branch as it is checked out at the archive (the attached one when its HEAD is
detached), and an archived state is version 4, which wsg 0.7 and earlier refuse to read. Branches are never deleted; worktrees are removed without `--force`, links only
unlinked; rules, notes, memory, `.learnings/`, knowledge and context stay as they are.

`--expect-ignored FILE` (only with `--delete-ignored`, else `invalid_input`) closes the gap between
the list an owner was shown and the run: FILE is exactly the `blockers.ignored` array of an earlier
`wsg archive … --dry-run --json` without `--delete-ignored`: `[{task, source, files, stamp}]`, `stamp`
as in "The stamp" under remove. The run plans as always, then compares its own ignored files with
FILE's — normalized: entries without files dropped, sorted by task and source, each one's files NFC,
each once, sorted; a leading BOM in FILE dropped. Any difference — a file more, a file less, another
stamp (something made, edited or deleted in a listed path) — refuses the plan, dry run or not, with
nothing changed: `invalid_input`, the message "the ignored files changed since you saw them" with the
files as they are now, `ignoredChanged` `true`, and `blockers.ignored` the fresh list in the same
shape, stamps included, ready to show and send back. An entry of FILE for a task this epic's archive
took already (a run that stopped part of the way, below) is no difference: the same FILE works for
the run again. Equal, each source agrees to its files, as they were, only: the re-checks right before
the removal compare the list and the stamp again. A change found before the first change of the run
is `invalid_input` with the plan, `ignoredChanged` `true` and `blockers.ignored` read again; found
after something was archived — a later task's re-check once an earlier task of the epic is archived,
or a source's own removal after the record was written — it is `step_failed` (the task rolled back,
the ones before it kept), and `result` `{done, failedTask, reason, ignoredChanged: true}`: run the dry
run again for the list. A FILE that does not read, is not JSON or is not such a list is
`invalid_input`. A `node_modules` wsg cloned and carried copies equal to the main checkout are never
in the list: they are deleted with the worktree as before. Without `--expect-ignored` nothing of this
applies.

`{workspace, kind, slug, epic, status, previous, archived, changed, deleteIgnored, ignoredChanged, removes, keeps, blockers, tasks, bytes, files, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace`, `kind`, `slug` | the workspace, its kind and directory name |
| `epic` | a task's epic, or `null` |
| `status` | `archived`; `null` for an epic, which has no status |
| `previous` | `{status, closed}` before the archive, kept in the record for `wsg unarchive`; `null` for an epic |
| `archived` | the date of the archive: today, or the date it was archived before |
| `changed` | `false` when it was archived already: nothing written |
| `deleteIgnored` | whether `--delete-ignored` was given |
| `ignoredChanged` | `true` when the run is refused because its ignored files are not the ones agreed — those `--expect-ignored` names, or, during the run, those the plan listed; else `false` |
| `removes` | what goes from the workspace itself: `[{name, mode, source, path, branch, sha, bytes, files, sizes, ignored, unpushed}]` — `source` the repository or directory, `path` the worktree or link in the workspace, `branch` and `sha` the worktree's branch and its tip (`null` for a link), `bytes` and `files` what the worktree holds (its files' apparent size and number, symlinks not followed; `0` for a link or a worktree already gone — an upper bound: copy-on-write clones free less), `sizes` the part of it git ignores, by kind: `{dependencies, build, other}`, each `{bytes, files}` (see below), `ignored` the ignored files that go with it (absolute), `unpushed` the commits not on the branch's upstream, or without one not on its base (`null`: could not tell) |
| `keeps` | `{folder, notes, memory, rules, context, branches}`: the workspace, its `notes.md` and `.claude-memory/` (`null` when there are none), its rule files (absolute), an epic's `context/` (`null` otherwise), and `branches` `[{task, name, repo, branch, sha}]` — every branch kept, the epic's tasks' included (`task` `null` for the workspace's own); `sha` is `null` for a workspace archived before (its record keeps no tip) |
| `blockers` | `{dirty, ignored, detached}`, each `[{task, source, …}]`: `changes` (as `git status --porcelain` shows them), `files` (absolute) with `stamp` (what they hold, see remove) or `commit`; `task` the epic's task it is in, else `null`. Empty lists when nothing refuses; with `--delete-ignored` `ignored` is empty, except in an `--expect-ignored` refusal, where it is the fresh list |
| `tasks` | an epic's tasks it takes: `[{task, workspace, status, previous, changed, removes, bytes, files}]`; a task archived on its own before is not taken (its record stays its own). `[]` for a task |
| `bytes`, `files` | the totals of every `removes`, the tasks' included: what is freed |
| `tasksMdUpdated` | whether a `tasks.md` block changed (planned, in a dry run) |

`removes[].sizes` splits what git ignores in the worktree (`git ls-files --others --ignored
--exclude-standard --directory`; an entry inside another listed directory goes with that directory) by
the last segment of each listed entry's path, exact match:

- `dependencies`: `node_modules`, `bower_components`, `.venv`, `venv`, `vendor`, `Pods`;
- `build`: `dist`, `build`, `out`, `target`, `.next`, `.nuxt`, `.output`, `.turbo`, `coverage`, `__pycache__`;
- `other`: every other ignored entry (`.env`, `logs/` and so on).

Everything under a listed entry is its kind: `packages/a/node_modules/` is dependencies, a `node_modules`
inside an ignored `dist/` is build. Tracked and untracked files are in no part, even a tracked `build/`.
Unlike `ignored`, the parts include a `node_modules` wsg cloned and carried copies: they are size on
disk, the same upper bound as `bytes`, counted the same way (apparent size, symlinks not followed). The
three parts sum to at most `bytes`. All three are always there; every part is `0` for a link, a worktree
already gone, a directory that is not wsg's worktree, or when git could not list the ignored files. The
real run and a refusal give the values of the plan, counted before anything is removed. There are no
totals of `sizes` per task or for the whole plan: add up `removes`. The lists may grow; a name not in
them is `other`.

Unpushed commits, a branch with no upstream, a `node_modules` wsg cloned and commits only the
worktree's HEAD reflog has (on no branch: they become unreachable) are warnings, never refusals.

### unarchive

`wsg unarchive [<task>]`: every source of the archive record attached again — a worktree on its branch
as it is, a link made again, a rule file the archive kept adopted as it is — and the status and closing
date it had put back; the record and the `<!-- wsg:archive -->` block go. A source that can't come
back (its checkout or its branch gone, the branch checked out in another worktree, its name taken in
the workspace) is `invalid_input` with `result` present, nothing changed. An epic brings back its
links and the tasks its archive took (the record's cascade) that are still archived by it, the tasks
first, the epic last: a task that fails is rolled back alone (`step_failed`, `result` `{done, failedTask,
reason}` as in archive), the ones before it stay unarchived, and the epic keeps its record so a run
again goes on. A task of an archived epic is not unarchived alone (`invalid_input`): it comes back
with its epic. The record goes only once every source is back, so a run killed half-way keeps it,
and a run again attaches what is missing; the sources still attached are left as they are, one listed
but gone from the workspace is attached again (a warning), and a worktree there on the recorded
branch but not listed (a run killed after `git worktree add`) is adopted as it is. A stop signal
during the plan is `interrupted`, "Cancelled, nothing changed." The
worktree comes back on the branch the record names: the one checked out when it was archived. Not archived: a no-op, `changed`
`false`. Ignored files deleted with `--delete-ignored` and copies made when the worktree was first
created do not come back; carried files and a cloned `node_modules` are copied again as the source
says.

`{workspace, kind, slug, epic, status, closed, archived, changed, restores, tasks, tasksMdUpdated}`

| Key | Value |
|---|---|
| `status`, `closed` | the status after, and its closing date while done; `null` for an epic |
| `archived` | the date it had been archived; `null` when it was not |
| `changed` | `false` when it was not archived: nothing written |
| `restores` | `[{name, mode, source, path, branch}]`, the sources attached again; `branch` `null` for a link |
| `tasks` | an epic's tasks it brings back: `[{task, workspace, status, closed, changed, restores}]` |
| `tasksMdUpdated` | whether a `tasks.md` block changed (planned, in a dry run) |

### reorder

`wsg reorder <item> (--before X | --after X | --to N)`: an epic's tasks, in two groups that never mix.
The task directories are ordered by `taskOrder` in the epic's `.claude/wsg.json` (a list of slugs,
each once; a slug no task has any more is ignored, a task it does not name comes after the ones it
does, by name), which the `<!-- wsg:tasks -->` block of `tasks.md`, `wsg list` and `wsg check` follow.
The tracker tasks are the list items under `## Other tasks` (the heading in any case, a `(synced …)`
or a `:` after it) in `tasks.md`, each named by the key it starts with, case ignored, and moved with its indented lines; the rest of the section (blank lines,
comments at column 0) stays where it is. In a task of an epic, its epic is the one acted on. The state
and `tasks.md` are written in one transaction under the epic's lock (`busy` when another command holds
it; a dry run takes none). Refused, `invalid_input` with `result` present, the same document with
`--dry-run` and without: an item or a target the epic has in neither group; a task directory whose
name is no slug (renamed by hand: the others are ordered without it, and a warning names it); the two in different groups; a move relative to itself; `--to` outside
1..the group's size; an archived epic; for a tracker task, no section, a section with an item
without a key, a key twice, a table, other text (a fenced block at column 0 too) or a comment or a
fence still open where the section ends (there is no `#N` addressing by position: `#12` is a key).
Refused before the plan, `invalid_input` with `result` `null`: no item, not exactly one of
`--before`, `--after`, `--to`, an unknown flag, a workspace that is not an epic or a task of one.
Moving a task where it is already is a no-op, `changed` `false`. The section's line ends are kept:
each line keeps its own, a line moved off the end gets the file's, and the file ends as it did.

`{workspace, item, group, from, to, order, changed, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace` | the epic |
| `item` | the task's slug, or the tracker key as `tasks.md` writes it; as given while the plan is refused before it is found |
| `group` | `task` or `tracker`; `null` when the item was not found |
| `from`, `to` | its position in its group before and after, from 1; `null` when refused before they are known |
| `order` | the group's order after the move: slugs or keys; `[]` when refused before it is known |
| `changed` | `false` when it is there already: nothing written |
| `tasksMdUpdated` | whether `tasks.md` changed (planned, in a dry run): the block for a task, the section for a tracker task |

### wave

`wsg wave <task> [N|none|--from-title]`: a task's wave in its epic's queue, kept in its `.claude/wsg.json`.
Without a value or `--from-title` it reads. The task is named and resolved as for `status`; its state and the epic's `tasks.md` are
written in one transaction under the epic's lock, then the task's (`busy` when another command holds
one; a dry run and a read take none). Refused, `invalid_input` with `result` present, the same document
with `--dry-run` and without: a task that is not of an epic (reading too), a wave that is no whole number
1..9999 or `none`, a change of an archived task, or `--from-title` without a valid numbered prefix.
Refused before the plan, `result` `null`: no task, an epic, an unknown flag, or both a value and
`--from-title`. Setting the wave it has is a no-op, `changed` `false`.

`--from-title` takes a leading `N. ` from the title (including on done tasks), saves the wave and
removes that prefix. The transaction rewrites first lines that exactly match the old template
heading. Divergent headings and a symbolic link at `plan.md` are left as they are, with a warning.
The migration does not read or write the target of the link.

`{workspace, task, epic, wave, previous, changed, title, previousTitle, files, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace`, `task`, `epic` | as in status |
| `wave`, `previous` | the wave after and before, or `null` for none; equal when reading |
| `changed` | whether the wave or the title changes |
| `title`, `previousTitle` | the task's title after and before |
| `files` | task-relative paths of headings rewritten (planned in a dry run); `[]` without `--from-title` |
| `tasksMdUpdated` | whether the epic's `tasks.md` changed (planned, in a dry run) |

### title

`wsg title <task> ["<title>"]`: a task's title, kept in its `.claude/wsg.json`. Without a title it
reads: without `--json` the title alone on stdout, the slug for a task that has none. The task is named
and resolved as for `status`; a title that starts with `-` goes after `--`. A new title is trimmed, then
written in one transaction under the epic's lock, then the task's (`busy` when another command holds
one; a dry run and a read take none): the state, the first line of each task file that exactly matches
the template heading with the old title (`AGENTS.md`, `CLAUDE.md`, `README.md`, `notes.md`,
`checklist.md`, `spec.md`, `plan.md`, `.learnings/LEARNINGS.md`, `.learnings/ERRORS.md`; the rest of
the file and its line endings as bytes), and the epic's `tasks.md`. A task without a title has its slug
as the old one. A first line that differs and a symbolic link at `plan.md` are left as they are, with a
warning; a missing file is skipped. A task without an epic is renamed without `tasks.md`; a done task
can be renamed. Refused, `invalid_input` with `result` present, the same document with `--dry-run` and
without: an empty title (after trimming), one of more than one line, a change of an archived task,
a heading file other than `plan.md` that is a symbolic link or sits under one.
Refused before the plan, `result` `null`: no task, an epic, an unknown flag. The title it has is a
no-op, `changed` `false`, nothing written. A failed write rolls everything back (`step_failed`).

`{workspace, task, epic, title, previousTitle, changed, files, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace`, `task`, `epic` | as in status; `epic` `null` for a task without one |
| `title` | the title after (the one read when reading; the slug for a task without one) |
| `previousTitle` | the title in the state before, `null` when it has none |
| `changed` | whether the title changes |
| `files` | task-relative paths of headings rewritten (planned in a dry run); `[]` when nothing changes |
| `tasksMdUpdated` | whether the epic's `tasks.md` changed (planned, in a dry run) |

### codes

`wsg codes [<epic>]`: a code for each task of an epic that has none. A code is `TASK-` and a number
padded with zeros to 4 digits (`TASK-0042`; 5 and more past 9999), kept as `code` in the task's
`.claude/wsg.json`; numbering is the epic's own, its counter `nextCode` in the epic's state (the
number the next code gets). The tasks without a code — made before codes: done and archived ones
too — get the numbers from `max(nextCode, the highest number a task has + 1)` on, in the order they
were made: `created`, then the birth time of the task's directory, then the slug. A code once given
never changes (`title`, `status`, `wave`, `archive`, `unarchive` keep it), and a number is never given
twice, even after its task is deleted or moved out. A task whose state does not read and a code two
tasks have are warnings, nothing is fixed. `new --epic` and `move` into an epic give codes the same way
first, skipping a task another command holds (a warning; it keeps no number). The epic found as for
`next`; a task outside an epic, a workspace that is no epic and an archived epic are `invalid_input`,
`result` `null`, the same with `--dry-run` and without. Written in one transaction under the epic's
lock, then each task's: the tasks' states, the epic's state, its `tasks.md`; a task another command
holds refuses the run (`busy`, nothing written); a failed write rolls everything back (`step_failed`).
A dry run takes no lock. Nothing to give is a no-op, `changed` `false`, exit 0. Not to be confused with
`code` in the result of `refresh` in an epic, which says why a task was not refreshed.

`{workspace, epic, assigned, nextCode, changed, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace` | the epic |
| `epic` | its slug |
| `assigned` | `[{task, path, code}]`: the tasks given a code (planned, in a dry run), in the order of their numbers; `[]` for none |
| `nextCode` | the epic's counter after: the number the next code gets |
| `changed` | whether anything is written: a code to give, the counter to move, or `tasks.md` to render again (an older wsg's render drops the codes from its block) |
| `tasksMdUpdated` | whether the epic's `tasks.md` changed (planned, in a dry run) |

### block and unblock

`wsg block <task> [--reason T] [--waits a,b]` replaces the task's blocked record with one of today:
the reason (one line, at most 200 characters, no control characters, no `<!--` or `-->`), the tasks of
the same epic it waits for, or both; at least one is given. A record with waits lifts by itself once
they are all done (`wsg next`, `wsg list`), one without them only by `wsg unblock <task>`, which removes
it. Written as `wave` writes. Refused, `invalid_input` with `result` present: a task that is not of an
epic, a change of an archived task, `block` on a done task, a bad reason, a wait that is no slug, the
task itself, no task of the epic or one that closes a circle (the circle is in the message). Refused
before the plan, `result` `null`: no task, `block` without `--reason` and `--waits`, an epic, an
unknown flag. The same reason and waits, or `unblock` of a task that is not blocked, is a no-op,
`changed` `false`, and keeps the record's date.

`{workspace, task, epic, blocked, previous, changed, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace`, `task`, `epic` | as in status |
| `blocked`, `previous` | the record after and before, as `blocked` in list, or `null` |
| `changed` | `false` when nothing was to change (nothing written) |
| `tasksMdUpdated` | whether the epic's `tasks.md` changed (planned, in a dry run) |

### start

`wsg start <task>` records the current UTC date in `.claude/wsg.json` for a standalone task or a
task of an epic. An epic task's queue is rendered again. Done and archived tasks are refused with
`invalid_input`. A repeat call succeeds with the original date and writes nothing.
Use a version with `wsg start` when promoting a started task so promotion drops this task-only key.

`{workspace, task, epic, started, previous, changed, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace`, `task`, `epic` | the task's directory, its slug, and the epic's slug or `null` for a standalone task |
| `started`, `previous` | the resulting date and the date before the command, or `null` where unset |
| `changed` | whether the date was set (planned with `--dry-run`) |
| `tasksMdUpdated` | whether the epic's `tasks.md` changed (planned with `--dry-run`); always `false` for a standalone task |

### next

`wsg next [<epic>]`: the queue of an epic, read from the same entry `wsg list` gives, so the two never
disagree. The epic named, by `<epic>` or `--ws` (both: `invalid_input`), else the one you are in or the
epic of the task you are in; anything else is `invalid_input`. Nothing ready is still exit 0, `next` `[]`.

`{workspace, epic, wave, next, ready, started, waiting, blocked}`

| Key | Value |
|---|---|
| `workspace` | the epic |
| `epic` | its slug |
| `wave` | the wave of the `next` tasks; `null` when none is ready or they have no wave |
| `next`, `ready`, `started`, `waiting`, `blocked` | the tasks with that `queue` (as in list) in the epic's order; `ready` holds the `next` ones too. A task: `{slug, path, title, description, ticket, code, wave, queue, blocked, waitingFor}`, each as in list |

### memory search

`wsg memory search <query...>`: a ranked search over what an epic has written down, read from the
Markdown files at every run (there is no index). The workspace is `--ws` or the one you are in; a task
of an epic searches its whole epic, archived tasks included, a task outside an epic its own folder.
Only reads. No query, a `--limit` outside 1-50, or no workspace is `invalid_input`. Nothing found is
still exit 0, `results` `[]`. A file over 512 KB is skipped, listed in `scanned.skipped` and named in
`warnings`.

`{query, workspace, epic, scanned, tookMs, results}`

| Key | Value |
|---|---|
| `query` | the words searched for, joined by spaces |
| `workspace` | the directory searched: the epic, or the task outside an epic |
| `epic` | `{slug, path}` of the epic searched; `null` for a task outside an epic |
| `scanned` | `{files, chunks, skipped}`: the files read, the records cut from them, and `[{path, reason}]` with `reason` `too_large` or `unreadable` |
| `tookMs` | the time of the search, the reading included, in milliseconds |
| `results` | the records found, best first, at most `--limit` (default 5) |

A result:

| Key | Value |
|---|---|
| `rank` | its place, from 1 |
| `path`, `line`, `endLine` | the file and the record's first and last line, from 1 |
| `heading` | the headings above the record, outermost first |
| `class` | where it comes from: `knowledge`, `decision` (the epic's `knowledge.md`, `decisions.md`), `rule` (the hand-written part of `.claude/rules/*.md`, the owner's sections of `AGENTS.md`), `outcome` (the epic's `tasks.md`), `finding` (`## For the epic` of a task's `notes.md`), `note` (other notes, `.learnings`, `.claude-memory`, `description.md`), `doc` (any other file), `merged` (under `### Merged into the epic`) |
| `task` | `{slug, status, archived}` of the task the record is in; `null` for the epic's own files. `status` is the task's status as its state holds it (`open`, `review`, `done`, `archived`, ...), `null` when its state does not read. Where the record is, never evidence for it |
| `date` | the first `YYYY-MM-DD` of the record, else of its nearest heading; `null` without one |
| `score` | the ranking score, comparable only within one search |
| `excerpt` | up to 3 lines and 280 characters of the record: the lines with the most words of the query, in their order; the best line gets its room first, and a long line is cut around its first word of the query, `...` where text was cut |
| `evidence` | what the record itself cites, at most 8: commit hashes in backticks and `file:line` references first, then URLs, then PRs and issues (`#12`; `shop #12` or `PR #12` when the word before names what it is of: `PR`, `MR`, `pull`, `issue`, a source of the workspace, or a capitalised or identifier-like word) |
| `supersedes` | `false`, or `{path}`: the record says it supersedes or replaces another, in the file it names in backticks (a `.claude/...` path is the epic's first), else its own |
| `superseded` | the record says "superseded by" (not after "not", "never" or "n't"), or "replaced by" followed by a Markdown link, a URL, or a path in backticks (with a `/` or `.md`), or its file's frontmatter has `status: deprecated` or `superseded_by` |
| `replacedBy` | what replaces it: an absolute path (a `.claude/...` path is the epic's first), a URL, or the frontmatter's `superseded_by` as written; `null` when not named |
| `mergedTo` | for a `merged` record, the files named by the nearest "To `...`" or "... -> `...`" line above it in its section, the epic's files first, absolute; `[]` otherwise |
| `also` | `[{path, line}]`, at most 2: records of other files that repeat this one, left out of `results`. Two records repeat each other when 70% of the smaller one's words are in the larger, the smaller has at least 5 words and at least half as many as the larger, and both or neither say no (not, no, n't, не, нет ...); the words of their text, not their headings |

```json
{
  "query": "checkout coupons",
  "workspace": "/home/alice/ws/shop",
  "epic": { "slug": "shop", "path": "/home/alice/ws/shop" },
  "scanned": { "files": 42, "chunks": 380, "skipped": [] },
  "tookMs": 35,
  "results": [{
    "rank": 1, "path": "/home/alice/ws/shop/knowledge.md", "line": 18, "endLine": 18,
    "heading": ["Knowledge: shop", "Pitfalls"], "class": "knowledge", "task": null,
    "date": "2026-12-02", "score": 7.412,
    "excerpt": "- The ACME shop checkout drops coupons while `coupon-sync-enabled` is on ...",
    "evidence": ["a1b2c3d", "PR #12"], "supersedes": false, "superseded": false,
    "replacedBy": null, "mergedTo": [], "also": [{ "path": "/home/alice/ws/shop/cart/notes.md", "line": 34 }]
  }]
}
```

### hide

`wsg hide <KEY>`: a tracker task of an epic hidden locally. Its item under `## Other tasks` in
`tasks.md`, found by its key with case ignored, is removed with its indented lines, and a comment
`<!-- hidden: KEY -->` at column 0 is written after the last line of the section that is not blank
(in a section left empty, after its heading and a blank line); the section's line ends are kept, the
new line gets the file's, and the file ends as it did. `trackerTasks` leaves the key out from then
on, and Syncing skips it. Nothing is written to the tracker. In a task of an epic, its epic is the
one acted on; `tasks.md` is written in a transaction under the epic's lock (`busy` when another
command holds it; a dry run takes none). A key hidden already and not listed is a no-op, `changed`
`false`; one hidden and listed again (a sync put it back) loses its item, the comment is not written
twice. Refused, `invalid_input` with `result` present, the same document with `--dry-run` and
without: a key that is no tracker key (`ACME-12`, `#12`), a key neither listed nor hidden, no
`tasks.md` or no section, an archived epic, a section with an item without a key, a key twice, a
table, other text or a comment or fence still open where the section ends. Refused before the plan,
`invalid_input` with `result` `null`: no key, an unknown flag, a workspace that is not an epic or a
task of one.

`{workspace, key, removed, commentAdded, changed, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace` | the epic |
| `key` | the key as the item writes it, else as the hidden comment does; as given while refused |
| `removed` | whether its item is removed |
| `commentAdded` | whether the `<!-- hidden: KEY -->` comment is written: `false` when it is there already |
| `changed` | `removed` or `commentAdded`: `false` means nothing written |
| `tasksMdUpdated` | whether `tasks.md` changed (planned, in a dry run) |

### move

`wsg move <task> (--epic E [--new-epic] [--title T] | --out)`: a task into an epic, from one epic into
another, or out of its epic to `WS_ROOT`. The directory moves in one rename, then the link of each
worktree under it with its repository is rewritten — its sources' and any other git lists there (a
Claude Code `--worktree` inside a source's, one made by hand) — (`<worktree>/.git` and git's `gitdir`
file for it, each absolute or relative as git wrote it; no worktree outside the task is touched) and
checked with git (`rev-parse`, `worktree list`, `status`), and
the task's state (`epic`, `ticket`, the sources' `from`, `moved`), its generated blocks, `autoMemoryDirectory`
in `.claude/settings.json` (its value alone, the file's formatting kept) and the `wsg check` and kind
lines of `README.md` (only when they are wsg's text as written) are put right; into an epic, `notes.md`
gets the `## For the epic` section a task made there has, when it has none; then the epic it left (`taskOrder` without it, `tasks.md`) and the
one it joined (`tasks.md`). One transaction, under the locks of the epics it touches, in the order of
their paths, then the task's (`busy` when another command holds one; a dry run takes none): a failure
or a stop signal renames the directory back and puts every file as it was. `--new-epic` makes `E` as
`wsg new E --kind epic` would, inside the same transaction; `E` may be the task's own name (the task
steps aside under a hidden name next to it while the epic is made). The state keeps `moved`:
`[{from, to, at}]`, the task's directory before and after each move, as on disk, and the date; `ws`
resumes a Claude Code session from those directories when the task's own has none. wsg never writes
under `~/.claude`.

Moving between epics keeps the task's `wave` and `blocked` record. Waits are resolved by task slug in
the destination epic. A wait whose target is missing stays unmet and is reported by `wsg list` and
`wsg check`. `--out` removes the moved task's `wave` and `blocked` fields.

Refused, `invalid_input` with `result` present, the same document with `--dry-run` and without: an
epic; an archived task, or an archived epic on either side; a task not right in `WS_ROOT`
or in an epic right in it, or whose directory above is not the epic its state names; a target that is
not an epic (or, with `--new-epic`, one that exists); a name taken there, case ignored (a task, a file,
one of the epic's reserved names or its sources' names); different file systems; a worktree under the
task git does not link both ways, one with a submodule checked out, a repository inside the task with
worktrees of its own (each named in `blockers.worktrees`); a source named like one of the target
epic's for another directory; a wait cycle that the move would create in the destination epic;
a marker the render can't handle; a task whose directory and state
disagree about its epic (a move that stopped between the rename and the state: README, Limitations). Refused before the plan, `invalid_input` with
`result` `null`: neither or both of `--epic` and `--out`, `--new-epic` without `--epic`, `--title`
without `--new-epic`, an unknown flag, an epic not right in `WS_ROOT`. A task where it would go
already is a no-op, `changed` `false`. Changes in a worktree are no refusal: they move with it. A done
task moves as it is, with a warning; so do entries under `## For the epic` its epic has not merged,
and a source of the target epic with a branch template the task has not attached (`wsg add <name>`).

Its code (see `codes`) is its epic's: `--out` drops it; into an epic, an old one is dropped and the
task gets the next code of the epic it joins (a new epic starts at `TASK-0001`), the epic's counter
moved in the same transaction. The tasks of that epic without a code get theirs first, in a
transaction of their own, as for `new`.

`{workspace, kind, slug, status, from, to, changed, newEpic, paths, blockers, regenerates, relinked, dropped, ticketDropped, code, previousCode, codeDropped, notesForEpic, tasksMdUpdated}`

| Key | Value |
|---|---|
| `workspace` | the task, where it is before the move |
| `kind` | `task`, or the kind of the workspace refused |
| `slug`, `status` | the task's directory name and status |
| `from`, `to` | `{epic, path}`: its epic's slug (`null` outside one) and its directory, before and after; `to.path` `null` when refused before it is known |
| `changed` | `false` when it is there already, or the plan is refused |
| `newEpic` | whether the move makes the epic |
| `paths` | `[{from, to}]`: the task's directory, then each worktree's under it, its sources' first |
| `blockers` | `{worktrees: [{name, path, repo}]}`: the worktrees that refuse the move |
| `regenerates` | the files rewritten, at their new paths, and the epics' `tasks.md` and state |
| `relinked` | the sources the target epic has too, the same name and directory: taken from it (`from` `"epic"`), as `wsg add <name>` in a task of it takes them |
| `dropped` | the sources taken from the old epic that become the task's own (`from` gone, their rule rewritten if wsg's text) |
| `ticketDropped` | out of an epic: whether the ticket key left the state |
| `code` | into an epic: the code the task gets there (planned, in a dry run), or the one it keeps when it is there already; `null` out of an epic and when refused |
| `previousCode` | the code the task had before, or `null` |
| `codeDropped` | out of an epic: whether a code left the state |
| `notesForEpic` | into an epic: whether `notes.md` gets the `## For the epic` section |
| `tasksMdUpdated` | `{from, to}`: whether the `tasks.md` block of the epic it left and of the one it joined changed (planned, in a dry run) |

### promote

`wsg promote [<task>] [--title T]`: a task becomes an epic in place, the same directory and path.
Stays: the text of `AGENTS.md`, `CLAUDE.md` and `notes.md` outside generated blocks and workspace-kind declarations, `.claude-memory`,
`.learnings`, `.claude/settings.json` (never read by the render nor written; when it lacks the epic's link directories or does not read, a warning: `wsg refresh` adds them),
the rules, the link and reference sources with their symlinks, every other file. Rewritten: `.claude/ws-kind`
and the state (`kind` `epic`, version 3; `status`, `closed`, `noCode`, `spec`, `moved`, `ticket`, `started`, `stage` dropped),
the README kind line when it is wsg's text as written, the workspace kind in the `AGENTS.md` introduction, a read-only rule
of a task without code when it is wsg's text (it becomes the epic's link rule; an edited one is a warning),
and the generated blocks rendered for an epic. Made where nothing is (`wx`; a file there is kept, with a
warning): `tasks.md`, `decisions.md`, `knowledge.md`, `.claude/rules/epic-knowledge.md`, the `wsg-epic-*`
skills. A workspace of wsg 0.1 (no state; `.claude/ws-kind`, or `CLAUDE.md` outside git) gets a fresh epic
state, slug the directory name, title its `AGENTS.md` heading; each top-level symlink to the root of a git
repository becomes a link source by the link's name, taken as it is (as `wsg add --link` of an existing
link); the `repo` pointer and other symlinks stay, listed in `leftAlone`. One transaction under the
task's lock (`busy`; a dry run takes none): a failure or a stop signal puts every file back.

Refused, `invalid_input` with `result` present, the same document with `--dry-run` and without: an epic;
a task of an epic (`wsg move <epic>/<task> --out` first); an archived task; a task with a worktree source
or a checkout in its directory (`blockers.worktrees`; `wsg move <task> --epic <name> --new-epic` nests it
instead; in a workspace without a state, the checkouts named without that hint); a task with a team; an unknown `.claude/ws-kind`; a symlink where it writes; a directory not right in `WS_ROOT`, or whose name
is no slug; a marker the render can't handle. Warnings, never refusals: a done task (its status goes),
the task-only files that stay, symlinks left alone, a directory named like a source or a reserved name,
open sessions keeping the old instructions.

`{workspace, slug, kind, legacy, title, changed, rewrites, creates, dropped, adopted, leftAlone, taskFiles, blockers}`

| Key | Value |
|---|---|
| `workspace`, `slug` | the directory, as on disk, and its name |
| `kind` | `task`, or the kind of the workspace refused |
| `legacy` | `true` for a workspace without `.claude/wsg.json` |
| `title` | the epic's title: `--title`, else the task's |
| `changed` | `false` when the plan is refused |
| `rewrites`, `creates` | the files rewritten and the files made, absolute, sorted |
| `dropped` | the state's keys that go |
| `adopted` | `[{name, path}]`: the symlinks taken as link sources (a workspace without a state) |
| `leftAlone` | `[{name, target}]`: the symlinks left as they are |
| `taskFiles` | the files only a task has, kept as plain files, the `repo` pointer included |
| `blockers` | `{worktrees: [{name, path}]}`: the worktrees that refuse it |

### upgrade

`wsg upgrade [<task>] [--ws <dir>]`: a task of wsg 0.1 (no `.claude/wsg.json`) becomes a task of the
current format in place, the same directory and path. Stays: `notes.md`, `.claude-memory`,
`.learnings`, the rules there are (byte for byte), the text of `AGENTS.md`, `CLAUDE.md` and `README.md`
outside the generated blocks, the worktrees on their branches, the symlinks, every other file;
nothing is fetched, no branch, worktree or commit is touched. Written: the state (`kind` `task`,
version 2, `status` `open`, `created` the directory's birth date, `title` the first `# ` heading of
`AGENTS.md`, else of `CLAUDE.md`, else the slug), each source found in the directory taken as it is:
a top-level directory whose `.git` is a file is a worktree of the repository git names (`path` that
checkout, `branch` the one checked out, `base` the same, `start` `attach`); a top-level symlink to
the root of a git repository is a link; one to a directory outside git is a reference (its `note`
from the 0.1 README table). A source's `target` comes from `mr-target-branch.txt` (the one the `repo`
pointer names), else the README sources table, the `Layout` line or its rule, else the repository's
default; its `verify` from its rule's `- Verification:` line, else the `Verification` bullet of
`AGENTS.md`, else empty (`verifyMissing`, a warning). Then the generated blocks are rendered into the
files as `wsg refresh` would, `settings.json` included (one that does not read, is no JSON object or
is a symlink stays as it is, with a warning). The lines wsg 0.1 wrote for these sources — the `Layout`
and `Verification` lines of `AGENTS.md`, the sources table, the line under it and the `Launch` section
of `README.md`, the imports of `CLAUDE.md` — go when they are exactly as it wrote them, the block put
where they were; a line that differs stays, with a warning. Made where nothing is: `AGENTS.md` (a
directory with only `CLAUDE.md`, which then gets `@AGENTS.md` under its title), `.claude/settings.json`
(the task template), `.claude/ws-kind`, a source's rule. A kept table row keeps its table whole, the
block after it; a directory 0.1 listed in `additionalDirectories` by a path that leads to a source goes. One transaction under the
task's lock (`busy`; a dry run takes none): a failure or a stop signal puts every file back.

Refused, `invalid_input` with `result` present, the same document with `--dry-run` and without: a
directory with `.claude/wsg.json` already (`legacy` `false`); an epic; an unknown `.claude/ws-kind`;
a directory not right in `WS_ROOT`, or whose name is no slug; a worktree on a detached HEAD, of a
repository that is gone, keeps git outside a checkout's `.git` or does not list it, one repository
held twice (two worktrees, a worktree and a link) — each in `blockers.worktrees`; a symlink where it
writes; a marker the render can't handle. Warnings, never refusals: a repository of its own in the
directory (`.git` a directory) and any other symlink, left alone; a source without a verification
command; a line of wsg 0.1 kept; a `process` of wsg 0.1, read as a task, its files kept; open
sessions keeping the old instructions.

`{workspace, slug, kind, legacy, title, changed, rewrites, creates, adopted, leftAlone, verifyMissing, blockers}`

| Key | Value |
|---|---|
| `workspace`, `slug` | the directory, as on disk, and its name |
| `kind` | `task`, or the kind of the workspace refused |
| `legacy` | `true` for a workspace without `.claude/wsg.json` |
| `title` | the task's title |
| `changed` | `false` when the plan is refused |
| `rewrites`, `creates` | the files rewritten and the files made, absolute, sorted |
| `adopted` | `[{name, path, mode, branch, target, verify, reference}]`: the sources, in the order of the state |
| `leftAlone` | `[{name, target}]`: what stays and is no source — a symlink and what it says, a repository of its own and its path |
| `verifyMissing` | the names of the repositories with no verification command found |
| `blockers` | `{worktrees: [{name, path, reason}]}`: the worktrees that refuse it; `reason` one of `detached`, `mainMissing`, `commonDir`, `unregistered`, `duplicate`, `refused` |

### context add, context note, context remove

An epic's context (epics only: a task is `invalid_input`). The epic is written in one
transaction under its lock, then every task of it is refreshed, each under its own lock; a task that
can't be refreshed is reported in `tasks`, never a rollback of the epic's change. A stop signal
during that refresh keeps the epic's change: `interrupted` with `rollback: "unknown"` and `result`
present, the tasks left with `code` `interrupted`.
A file or note edited by hand since wsg wrote it is refused by `context remove` and
`context note --replace` (`invalid_input`) unless `--discard-edits` is given.

`{workspace, item, files, restartNeeded, tasks}`

| Key | Value |
|---|---|
| `workspace` | the epic |
| `item` | the item added, rewritten or removed, as in `context list`; `null` when a refused plan got no further |
| `files` | the epic's paths written or removed: the copied file or the note, `AGENTS.md`, `.claude/wsg.json`; `[]` when refused |
| `restartNeeded` | whether the index block changed: a session already running keeps the `AGENTS.md` it started with (the files themselves are readable at once) |
| `tasks` | `[{task, path, refreshed, code, reason}]`, one per task directory of the epic, by name (one whose state does not read included, as `failed`). `refreshed` `true` once its generated parts were rendered again, with `code` and `reason` `null`; otherwise `code` says why, a stable value (a reason, not a task's code — see `codes`): `done` (left as it is), `archived` (left as it is), `busy` (another wsg command holds it), `other_epic` (its state names another epic), `interrupted` (stopped before it), `failed`; `reason` says the same for people. A task not refreshed catches up at its next `wsg refresh`. In a dry run nothing is refreshed: `refreshed` `false` with `code` and `reason` `null` for each task a real run would refresh |

### context list

`{workspace, items, blockBytes}`. Read-only. `items`: `[{id, type, title, description, url, path,
bytes, binary, copied}]` in their order; `type` `file`, `note` or `link`; `url` only for a link, `path`
(absolute) and `bytes` only for a file or a note, else `null`; `binary` `true` for a file that is
not UTF-8 text; `copied` `true` for a note and for a file wsg copied in — `context remove` deletes
those — `false` for a link and for a file that was in `context/` already and was only listed, which a
removal only unlists. `blockBytes`: the size of the `<!-- wsg:epic-context -->` block every task carries,
markers included.

### refresh

`{workspace, files, settingsChanged, tasks}`. The plain `wsg refresh --dry-run` keeps its own JSON
(relative paths, `errors`, `warnings`); with `--json` it is this envelope, `dryRun` `true`. A
generated part that can't be rendered (a broken marker, a `.mcp.json` that does not read, an entry
of the owner's in it by the name of the epic's server) is `invalid_input`, nothing written. The
writes are one transaction: one that fails (a read-only file) puts back those before it and is
`step_failed` with `rollback` and `kept`. With `--tasks` that is the epic's own write; a task that
fails is in `tasks`.

| Key | Value |
|---|---|
| `workspace` | the workspace |
| `files` | the paths written or removed (planned, in a dry run); `[]` when there was nothing to bring up to date |
| `settingsChanged` | whether `.claude/settings.json` changed: a running session keeps the settings it started with |
| `tasks` | with `--tasks` (an epic only; anything else is `invalid_input`): every task of the epic, after the epic, each under its own lock, as in `context add`; `null` without `--tasks` |

### mcp add, mcp remove, mcp disable, mcp enable

An epic's MCP servers for Claude Code and Codex (epics only: a task is `invalid_input`).
`--agent claude|codex` narrows `add`, `disable` and `enable` to one agent; another value is
`invalid_input`. The epic is written in one transaction under its lock — its
`.claude/wsg.json`, `.mcp.json` (the epic's servers, next to the owner's own entries, which are
kept), `.claude/settings.json` (`enabledMcpjsonServers`, `deniedMcpServers`, the owner's entries
kept) and the `# wsg:mcp` block of `.codex/config.toml` (the owner's text outside it kept; the
file and its directory made when there was none, removed when the block was all of it) — then every
task of it is refreshed as in `context add`. `add` without `--agent` of a server Codex can't take
(`${...}` renaming a variable or in the command, an argument or the URL; a name the Codex config
has; a name the owner's part of the epic's `.codex/config.toml` has) is added for Claude Code only,
with a warning; with `--agent codex` it is `invalid_input`. `disable --agent codex` of a name the
Codex config (`$CODEX_HOME/config.toml`, else `~/.codex/config.toml`) does not have is
`invalid_input`; `disable` without `--agent` of such a name turns it off for Claude Code only, with
a warning. `disable` of the epic's own server is `invalid_input`, except `disable --agent codex` of
one whose `agents` lack `codex`: it turns off Codex's global server of that name. `add` of a name
turned off for Claude Code is `invalid_input`; of a name turned off for Codex only, it is
`invalid_input` unless the server ends up Claude Code's only. A server of the epic left out of one
workspace's block (the owner's part of that file has it) is a warning, not a refusal. An epic whose state a wsg without Codex support wrote is read with each
Claude-only server meant for both agents where Codex can take it, once, and the state then names
the servers it has decided in `mcpDecided`. A name the owner's `.mcp.json` has
already is refused, never overwritten. `--env NAME=value` with a name that looks like a secret
(`TOKEN`, `KEY`, `SECRET`, `PASSWORD`, `AUTH`, … as a whole name or a part between `_`, `-`, `.`)
is `invalid_input`; an argument or a URL that looks like it carries one is a warning, naming the
argument's position and flag, never its value. `disable` of a name already off and `enable` of one
that is not off change nothing: `ok` with a warning, `restartNeeded` `false`.

`{workspace, name, server, disabled, files, settingsChanged, restartNeeded, tasks}`

| Key | Value |
|---|---|
| `workspace` | the epic |
| `name` | the server's name as given (as the epic has it, for `remove`) |
| `server` | the server added or removed, as in `mcp list`; `null` for `disable`, `enable` and a refused plan that got no further |
| `disabled` | `{claude: [names], codex: [names]}`: the global servers the epic turns off for each agent, after the command (as they are, when refused); both keys always there |
| `files` | the epic's paths written or removed: `.mcp.json`, `.claude/settings.json`, `.codex/config.toml`, `.claude/wsg.json`; `[]` when refused |
| `settingsChanged` | whether the epic's `.claude/settings.json` changed |
| `restartNeeded` | whether a running session of the epic or of an open task would start other servers now: a file of the epic other than its `.claude/wsg.json` changed, or a refresh of an open task would change its files. Claude Code and Codex read them when a session starts. `false` when refused |
| `tasks` | as in `context add` |

### mcp list

`{workspace, servers, disabled, global, missingEnv, codex}`. Read-only.

| Key | Value |
|---|---|
| `servers` | `[{name, transport, command, args, url, env, bearerEnv, agents}]` in their order. `transport` `stdio` (`command`, `args`; `url` `null`) or `http` (`url`; `command` `null`, `args` `[]`). `env`: the names of the variables the server gets, never a value — neither one forwarded from the environment (`${NAME}` in `.mcp.json`) nor a literal given with `--env NAME=value`. `bearerEnv`: the name of the variable that holds an http server's token, or `null`. `agents`: the agents the server is for, `["claude"]`, `["codex"]` or `["claude", "codex"]` |
| `disabled` | `{claude: [names], codex: [names]}`: the global servers the epic turns off, per agent; both keys always there. For `claude`, any name Claude Code may know one by — `plugin:<plugin>:<server>` for a plugin's; for `codex`, names of the Codex config's servers (a name it no longer has is kept in the state but left out of the block, and `wsg check` warns) |
| `global` | `{claude: [{name, transport}], codex: [{name, transport}]}`: the servers of the user-scope Claude Code config (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`) and of the Codex config (`$CODEX_HOME/config.toml`, else `~/.codex/config.toml`), names and transports only. Plugin servers and claude.ai connectors are not in the Claude Code file, so not here: a UI that turns servers off takes a free-text name too. For Codex, `[mcp_servers.<name>]` tables and dotted keys are read; `mcp_servers = {...}` as one inline value, Codex's system and managed layers and plugin servers are not |
| `missingEnv` | the variables the epic's servers read that the environment wsg runs in has no value for |
| `codex` | `{home, configFound}`: the Codex home wsg read (`$CODEX_HOME`, else `~/.codex`) and whether its `config.toml` is there |

`command`, `args` and `url` are what the owner gave. A token typed into them by hand is in the
result, and in `.mcp.json`, which every task's agent can read: `mcp add` warns about it; keep
secrets in variables.

### studio install

The latest wsg studio build (macOS on Apple silicon only) from the public
`korbutds/wsg-studio-releases`: `wsg-studio-mac-arm64.zip` of its latest release, checked against
`wsg-studio-mac-arm64.zip.sha256`, unpacked with `ditto` and put in place of the old copy. Needs no
workspace and no settings. `invalid_input`, nothing touched: another platform, Studio running (it is
never quit by wsg) or `pgrep` failing at the first check (wsg does not guess),
`WSG_STUDIO_RELEASES_URL` that is not https. `step_failed`: neither `/Applications` nor
`~/Applications` can be written; no release yet (404), another HTTP status, a network error or
timeout, a redirect that is not https or too many redirects; a `.sha256` that does not read, a zip
that does not match it; the temp dir, the zip or the staging directory that can't be written; an
unpack that fails or holds no `wsg studio.app`, an unpacked download that can't be read; Studio
started during the download, or `pgrep` failing at the check before the swap; the swap failing. `interrupted` (exit 130): Ctrl+C, a closed
terminal or `kill` during the download, the unpack or a `pgrep` check (a `pgrep` ended by the
signal is the interruption, not a failing `pgrep`) — the download is stopped, `ditto` too, and
the temp files are removed before the exit; the swap itself is not interrupted. `rollback`: `none`
before the target directory was touched, `done` after (the old copy is as it was; a
`~/Applications` made for the install is removed again), `incomplete` when the old copy could not
be put back (the message names where it is: `<dir>/.wsg studio.app.old-<pid>`, in `kept`) or the
hidden staging directory (`<dir>/.wsg-studio-install-*`) could not be removed: it is in `kept` and
`details`. A quarantine flag found on the installed app is a warning, never removed by wsg.
`--dry-run` checks the platform and Studio, fetches only the `.sha256` and writes nothing.

`{app, dir, replaced, sha256, asset, url, quarantine}`

| Key | Value |
|---|---|
| `app` | the installed app: `<dir>/wsg studio.app` |
| `dir` | `/Applications`, or `~/Applications` when `/Applications` can't be written |
| `replaced` | whether an old copy was replaced (in a dry run: would be) |
| `sha256` | the hash of the zip (in a dry run: the one its `.sha256` gives) |
| `asset` | `wsg-studio-mac-arm64.zip` |
| `url` | the zip's URL, before redirects |
| `quarantine` | whether the installed app has `com.apple.quarantine`; `null` in a dry run or when `xattr` could not tell |

### --version

`wsg --version --json`: `result` is `{version}`, `command` `null`.
