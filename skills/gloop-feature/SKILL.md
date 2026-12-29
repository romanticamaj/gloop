---
name: gloop-feature
description: Day-to-day building in a project set up with gloop - turn a goal or a list into feature manifests, build one feature or one fix test-first, get it reviewed, land it on the integration branch, run many features as a milestone, and pick up exactly where a dead session stopped. Use when the user says "build the next feature", "fix this bug", "continue", "continue where we left off", "where were we", "what's next", "break this list into features", "here are 25 features", "run the milestone", "the last session died", 「做下一個功能」, 「修這個 bug」, 「繼續」, 「接著上次做」, 「接著做」, 「上次做到哪」, 「把這些需求拆成功能」, 「跑里程碑」, or when the repository has `tools/gloop/features.mjs` and the request is to build, fix or continue work. Not for deploying or uploading (gloop-ship) or for first-time project setup (gloop).
---

# gLoop: feature

How work gets from "the owner wants X" to "X is on the integration branch, proven by tests the owner can
name". The state lives in the project: feature manifests under `features/`, commits with a `Feature: <id>`
trailer, and run records under `.gloop/runs/`. Nothing is kept in your memory or in a hand-written log,
so a new session can always find the place.

Needs `tools/gloop/features.mjs` in the project. If it is missing, install the `features` piece with the
`gloop` skill first. Milestone runs also need the `milestones` piece. In an agent other than Claude Code, read `docs/agents.md` in the project first: the tools, the reviewer and the way a go is run differ.

What it is not: everything here is proven on this machine (unit tests, the project's own simulators and
emulators, a local production build of the site). Landing on the integration branch deploys nothing. The
guard hook is a seat belt against accidents, not a lock; the stamp and the trailers are records an agent
could forge, so the independent review and the owner's look are what catch a wrong feature. The milestone
Workflow script has not been run in the real Workflow tool.

## Every session starts here

Run these before anything else, whatever the user asked:

```bash
node tools/gloop/features.mjs handoff     # what landed, what is in flight and at which phase, what waits on the owner (owner steps, open requests), what is next
node tools/gloop/doctor.mjs --resume      # reports what a dead session left behind; removes nothing
node tools/gloop/features.mjs next        # the one thing to work on now, and why
```

These three are the whole start-of-session procedure (the handoff already lists pending owner steps;
`setup.mjs pending` has their full text). Read the whole handoff. Every `features.mjs` command works from the
main checkout and from any worktree. `next` follows the owner's order (`order` in each manifest), after
dependencies. Then:

- **"Requests that stopped before they finished"** is not empty: a release, deploy or setup request was
  refused or left pending. Tell the owner first; it is theirs to restart (see "Requests that are not features").
- **Something is in flight** (a feature under "In flight"): a session stopped or died. Go to
  [Resume](#resume-after-a-dead-session), even if the user asked for something new; tell them what you found
  and finish or park it first. Park: `features.mjs phase <id> <phase> --end --outcome parked --note "<why>"`.
  A Phase line that says `parked` is not dead and waits on nobody: its Next line says how to pick it up.
- **"FIX FIRST"** appears under "Waiting on the owner": the owner asked for a fix to something landed. It
  goes before new work. Use the small loop.
- **Otherwise** pick the size below.

Never answer "where were we" from memory, an earlier summary, or your own reading of `git log`.

## Pick the size

| What you can observe | Size | Where |
|---|---|---|
| A bug, or a change that one acceptance item and one test can pin. No new manifest is needed | **Small loop** | below |
| `features.mjs next` names a feature, and you are one session | **Feature loop** | below, detail in `references/feature-loop.md` |
| A milestone manifest exists, more than one of its features is left, and the owner asked to run it or wants features built side by side | **Milestone run** | the project skill `gloop-milestone`, detail in `references/milestone-run.md` |
| A goal, an idea, a list, or spec items without a test (`spec.mjs list` says `NO TEST`), with no manifests yet | **Intake first** | `references/intake.md` |

If a "small" change turns out to need a second acceptance item, a contract or schema change, or work on a
second surface that is not the same fix, stop and make it a feature (intake).

## Small loop (a fix, or a change under one acceptance item)

1. **Failing test first.** Write the test that shows the bug or pins the new behaviour. Run it. It must
   fail, and for the reason you expect. A test that passes before the fix proves nothing.
2. **Fix** until that test passes. Change nothing else.
3. **Other platform.** If the behaviour is visible to users on both platforms, repeat steps 1 and 2 there
   in the same branch. If it is not, say in the commit body why the other platform is unaffected.
4. **Check.** Stage the files you changed by name, so the stamp matches what you commit (not `git add -A`:
   it also stages whatever else lies in the tree). A new test file starts with `// Protects: <what breaks if
   this test is deleted>` and `// Scope: <what it covers and does not>`; the `commits` gate requires both.
   ```bash
   git add <paths> && git status --short
   node tools/gloop/check.mjs --changed
   ```
   Red: see [When a gate is red](#when-a-gate-is-red).
5. **Commit with trailers.** `Stamp:` is the tree the gates were green on:
   ```bash
   git commit -m "fix: <what was wrong, in the user's terms>" \
     -m "<the test that now pins it>" \
     -m "Feature: <id>
   Stamp: $(git write-tree)"
   ```
   `Feature: <id>` only when the fix belongs to a feature that is not landed yet, or the owner asked for it
   on a landed one. A `fix:` commit without a test needs `No-Test-Reason: <why>`; the other trailers
   (`Covers-Fix:`, `No-Parity-Reason:`, `No-Learning-Reason:`, `Refs:`) are in `references/feature-loop.md` §2.
6. **Land** on the integration branch the way the project lands (a merge, or a pull request against it).
   Never on the production branch. Then `node tools/gloop/features.mjs status` shows no surprise.

Done when the new test is on the integration branch and `check --changed` was green on that exact tree.

## Feature loop (one feature, one session, by hand)

Each phase is recorded when you enter it and when you leave it. That record is the only thing a later
session has if this one dies, so write it first, not afterwards.

| Phase | You do | Record |
|---|---|---|
| plan | `features.mjs show <id>`. Check every acceptance item can be built and tested as written. Write the plan (per item: the failing test first, then the files) to `plan.md` in `features.mjs run-dir <id>`. If an item is wrong: stop, [scope change](#scope-decisions-and-what-is-never-delegated). **No plan, no build.** | `phase <id> plan --start` … `--end` |
| build | **First migration of the project and no `tools/gloop/testdb.sh`? Stop and add the `testdb` piece with the `gloop` skill first.** Work in the feature's worktree (`node tools/gloop/worktree.mjs new feature-<id>`; it links the machine file and runs `worktree.afterNew` from `gloop.config.json`, for the website `npm ci --prefix web`). Per item: failing test, commit (`test: … (failing)`), implement, commit (`feat: …`), `features.mjs result <id> <item> pass`. Every commit has `Feature: <id>` among its trailers. A red test in a commit on the feature branch is expected; gates are run when the build is complete: `check.mjs --changed --base <integration> --level heavy` until green (everything except simulator and emulator gates; plus `check.mjs --gate <name>` for a device gate that holds an item's own test). | `phase <id> build --start` … `--end` |
| verify | Someone who did not write it reads the diff against the acceptance items. Depth depends on `risk`. Findings are saved with `features.mjs findings`. | `phase <id> verify --start` … `--end --outcome ok\|fail` |
| fix | Only after a failed verify. Per finding: test first, then fix. At most the rounds the risk allows, then stop and report. | `phase <id> fix --start` … `--end` |
| land | Update from the integration branch, run all gates once (simulator and emulator gates run here), merge with the checklist and the `Stamp:` trailer. | `phase <id> land --start` … `--end` |
| cleanup | After `land --end`: `node tools/gloop/features.mjs cleanup <id>` removes the worktree and the merged branch. Run records stay. | recorded by that command |

Commands, review depth by risk, the reviewer brief, the landing message and the owner's look are in
`references/feature-loop.md`: read it before your first feature in a project, and at verify and land. Done
when `features.mjs status` shows the feature `done`, or `awaiting-owner` with the owner told what to look at.

## Resume after a dead session

The owner says "continue", or the handoff shows a feature in flight. Do this in order; do not skip to coding.

1. The handoff you already ran. Under "In flight" each feature has a **Phase** line ("stopped inside build …"
   or "build ended ok …") and a **Next** line. The Next line is your instruction; the steps below are how
   to carry it out safely.
2. `node tools/gloop/features.mjs feature-status <id>`. Per acceptance item it says whether the named
   test exists on the branch, its last result, and which gates are stamped on this tree. The dead session
   was at the first item whose test does **not exist** yet. An item that reads `stale: pass recorded at
   <older commit>` is finished: do not redo or re-record it (`references/resume.md`, "Results that are "stale"").
3. Before running any gate, read what `node tools/gloop/doctor.mjs --resume` reported. It removes
   nothing; `doctor.mjs --resume --clean` removes this project's leftovers and never a worktree with an open
   run record (`references/resume.md`, "Leftovers from the dead session").
4. Look at the worktree the handoff names. If it reports uncommitted files, read `git status` (new files
   show only there; open them) and `git diff` in that worktree: this is the step the dead session was in
   the middle of. Keep it if it fits the plan; otherwise stash it with a note. Never delete it unread.
5. Read `plan.md` and `findings.md` if they exist. They are in the main checkout:
   `node tools/gloop/features.mjs run-dir <id>` prints the directory.
6. Take over the phase: `node tools/gloop/features.mjs phase <id> <phase> --start --note "resumed"`. It
   prints that the dead phase was closed as abandoned; the history is in `features.mjs show <id>`. From now
   on the handoff's Phase line ends with `— note: resumed`: that is you.
7. Continue the feature loop from that phase (`references/feature-loop.md` has its commands). Do not
   restart the feature. The command that runs one test is the project's: the gate's `cmd` in `gates.json`.
8. Tell the owner in two lines what you found and where you are continuing.

If the record and git disagree (the record says landed, git does not; the branch is gone), trust git, say
what disagrees, and ask before repairing. More cases in `references/resume.md`.

## When a gate is red

- Read the gate's log before doing anything. A real red is not rerun in the hope that it passes.
- Red because of your change: fix it, test first. With the `spec` piece every fix leaves a learnings entry, and its last gate has its own reds: `references/failures.md`.
- Red for a reason outside your change (another feature, the machine, a flaky test): that is its own fix on
  the integration branch, by the small loop. Your feature waits.
- The same gate red twice on one branch after a fix attempt: stop and report to the owner with the log lines.
- Never lower a threshold, raise a timeout or retry count, mark a test skipped, delete a test, weaken an
  acceptance item, or pass a flag that skips a gate. Each of those needs the owner's ruling, recorded in
  `docs/decisions.md` first.
- A missing tool or device for a gate is a red, not a skip.

## Looking at the running app or site

Tests say the behaviour holds, not that the screen looks right. For every new or visibly changed screen, and
before every owner's look: start the app (`sim.sh phone launch …`, `emu.sh launch phone …`) or build the site
(`bash web/scripts/look.sh <dir> <path>`), take screenshots, read them, and attach them with
`node tools/gloop/features.mjs evidence <id> <file>…`. Exact commands: `references/feature-loop.md` §8.

## Requests that are not features

A website-only, backend-only, release or setup request still leaves a trace. Done now by another skill:
nothing more. Refused (no consent, a red check, a missing owner step) or left pending: record it before you
answer, and commit `features/requests.jsonl`.

```bash
node tools/gloop/features.mjs request add --kind release-web --words "<the owner's words>" --stopped "<why>"
node tools/gloop/features.mjs request close <n> --outcome done|withdrawn --note "<what happened>"
```

Kinds: `release-web`, `release-ios`, `release-android`, `backend-deploy`, `setup`, `other`. Open requests
appear in every handoff until closed (`request list` shows them).

## Scope, decisions, and what is never delegated

Any change to what will be built (add, split, defer, reword an acceptance item) is a docs commit that
changes the manifest and `docs/decisions.md` together and says who decided. Ideas that are not features yet
go to `features/backlog.md`. The ladder for a decision you cannot make, and the fixed phrase for delegated
decisions, are in `references/decisions.md`.

Never delegated to any agent, whatever the standing instructions: secrets, keys and certificates; spending
money or adding a paid service; repository and service settings; deploys, uploads and anything on the
production branch; reversing a recorded decision; accepting a feature marked `ownerVerify`; settling a human
gate; lowering a gate. Subagents never run `tools/gloop/go.mjs`; they return `blocked`.

## Other skills in a gloop repository

- TDD, debugging, review and brainstorming skills: yes, **inside a phase**; output goes into the run directory or the commit.
- `flywheel`, `session-relay` and planning skills with their own state files (`progress.md`, `handoff.md`,
  `task_plan.md`): **no**. The meta-test fails on a tracked file of those names; an ignored one is not caught.
- Skills that commit, push, merge or deploy on their own: **not for landing** (that is the land phase).

## References

| File | Read it when |
|---|---|
| `references/intake.md` | the owner hands you a goal or a list; you need to size or slice a feature |
| `references/feature-loop.md` | before your first feature here; at verify and at land; for the owner's look |
| `references/milestone-run.md` | several features, subagents, or the Workflow tool |
| `references/resume.md` | the resume steps above did not settle it |
| `references/decisions.md` | a scope change, a blocked decision, a red gate you want to argue with |
| `references/failures.md` | before a `fix:` commit with the `spec` piece; `spec-results` is red; a bug came back |
| `references/mechanisms.md` | you wonder why a step exists, or want to drop one |
