---
name: gloop
description: Start a new product repo (mobile app, backend, website, or any mix) with a test harness that agents can run unattended, consent-gated deploys, and state on disk so the next session continues without re-explaining. Also adds or upgrades one part of that setup later. Use when the user says "start a new app", "new project for an iOS and Android app", "scaffold the backend / website", "set up the repo like my other projects", "continue setting up", "add the test database", "I'm about to write the first migration", "add release lanes", "add the parity check", "add CI", "upgrade gloop", 「開新專案」, 「新的 App」, 「建一個新 app」, 「建後端」, 「做網站」, 「繼續設定」, 「加測試資料庫」, 「我要寫第一個 migration 了」, 「要開始寫 migration」, 「升級 gloop」, or when a repo has `gloop.config.json` and a `tools/gloop/` script is missing. For building features in such a repo use `gloop-feature`; for deploying or releasing use `gloop-ship`.
---

# gLoop

Sets up a product repo in which every change is checked by one command, a deploy runs through one script that asks the owner first, and
every fact the next session needs is on disk. The setup is made of **pieces**. Day 0 installs only what the
product needs now; each other piece is added when its trigger appears. Day 0 is finished when the **local
walking skeleton** is green (step 7), not when the files exist.

In the commands below `<skill>` is the folder that holds this file; inside a project
`node tools/gloop/conf.mjs get --local gloopSkill` prints it. Run them from the project root. In an agent other than Claude Code, read the project's `docs/agents.md` once it exists: the tools named here and the way a go is run differ.

## What this is, and what it is not

- **Day 0 proves things on this machine only**: one unit test and one UI or end-to-end test per surface, on
  the project's own simulator, emulator or local production build. Nothing is deployed and no migration is
  applied on day 0. The **first-deploy skeleton** (one migration applied, one page live with `version.json`)
  is the done-criterion of the first release, in `gloop-ship`.
- **Tested templates exist for one stack**: native iOS (SwiftUI), native Android (Compose), Supabase, Next.js
  on Vercel. For another stack you write the gate commands yourself ("Another stack" below).
- **"CD" here means an agent on the owner's Mac running gated scripts.** Hosted CI (the `ci` piece) runs the
  fast gates only; device gates are trusted through local stamps. Store work uses fastlane with the machine's
  App Store Connect API key and Play service account. No store lane from these templates has run against
  Apple or Google, and no template has been deployed to a real host.
- **The guard hook is a seat belt against accidents, not a lock.** What really stops a wrong release is set
  up by the owner: branch protection the agent's login cannot bypass, least-privilege tokens, and a session
  with permission prompts on, so that a `go.mjs --go` line run as a command is shown to the owner first
  (`references/owner-steps.md`; the limits are listed in `references/pieces.md`, "Guard").
- Each surface reference ends with what was run on real tools, with the date, and what was not.

## Which case are you in

| You see | Do |
|---|---|
| An empty or new directory, the user wants to start a product | Steps 1 to 8 |
| `gloop.config.json` exists, setup is unfinished | Read `docs/setup.md`, run `node tools/gloop/doctor.mjs --resume` and `node tools/gloop/setup.mjs pending`, continue from the first step that is not done |
| The repo is set up and a trigger in the piece table appeared, the user asks for a piece or an upgrade, or an engine script has a bug | "Add a piece later, and upgrade" |
| The owner chose the real bundle id, package name or site address | `node <skill>/scripts/gloop.mjs set bundleId=<id>` (or `androidPackage=`, `web.url=`), then `check.mjs --all` |
| The project is abandoned or moves to another machine | "Take it off this machine" |
| An existing repo without gloop | Tell the user this skill starts new repos. `init --force` only lays the core over an existing tree; say what it will add and ask first |

## Steps

### 1. Intake: ask once, in one batch

Read `references/intake.md` and ask its questions in a single message (stack first: it is the most expensive
choice). Every question has a default and may be answered "decide later". Ask nothing the user already said.

### 2. Initialise

```bash
node <skill>/scripts/gloop.mjs init --name "<Name>" --slug <slug> --surfaces ios,android,web,backend
```

`--surfaces` only records the list; step 4 installs. `init` prints what it created (among it the untracked
machine file `gloop.local.json`) and never commits. Write the intake answers, dated, into
`docs/decisions.md` (with the Edit tool, not from a shell), and the product paragraph at the top of `AGENTS.md`.

### 3. First local commit

Ask the owner: "May I commit locally? Nothing is pushed." Then, on the integration branch:
`git add -A && git commit -m "chore: scaffold <name>"`. It comes this early because the website's end-to-end
gate records `HEAD` and feature worktrees start from a commit. If the owner says no, stop and say why.

### 4. Install the day-0 pieces

```bash
node <skill>/scripts/gloop.mjs add features
node <skill>/scripts/gloop.mjs add ios        # each surface the product has: ios, android, web, backend
```

- `add ios` and `add android` need no id. Without `--set bundleId=<id>` / `--set androidPackage=<id>` they use
  the placeholder `com.example.<slug without dashes>`. The owner steps `ios-bundle-id` and `android-package`
  stay open, and a release is blocked, until `gloop.mjs set bundleId=<id>` replaces it everywhere.
- `add` pulls in what a piece requires and prints the commands that prove the piece works.
- Do **not** install on day 0: `ledger`, `testdb`, `parity`, `milestones`, `release*`, `ci`, `nightly` (triggers
  below; Android unit tests pass without `parity`). A written spec on day 0: `add spec` too, then `docs/spec/README.md`.
- Read, for each installed surface, the first section of its reference and its "what was verified" section
  now, the rest when its trigger appears: `references/app.md`, `references/web.md`, `references/backend.md`.

### 5. Doctor, after the pieces

```bash
node tools/gloop/doctor.mjs --allocate
```

Run after step 4, because the pieces declare what it checks (tools, machine-file keys, device names and ports
that collide with no other project). Never open a credential file to "check" it. A missing tool is the
owner's to install unless they tell you to; a missing key is filled by asking the owner.

Then run each piece's proof commands that prepare the machine (for the website: `(cd web && npm install)` and
`(cd web && npx playwright install chromium)`; for Android: `emu.sh create phone` and `create tablet`), and
commit again (`web/package-lock.json` must be tracked: worktrees, CI and the nightly install from it).

### 6. Owner steps

```bash
node tools/gloop/setup.mjs pending
```

Show the owner the pending list in order, with each step's lead time and whether it can be undone
(`references/owner-steps.md`: the order across pieces, which steps block day 0 or only the first release,
which are the real security boundaries). When the owner says a step is done, run
`node tools/gloop/setup.mjs pending <id> --verify` (that step's read-only check), then
`node tools/gloop/setup.mjs done <id>`. You never do an owner step yourself. Writing a machine fact the owner
told you is not one: `node <skill>/scripts/gloop.mjs set --local <key>=<value>` (not `dockerHost`: the owner edits it).

### 7. Prove the local walking skeleton

Day 0 is done when all of these are true. Show the owner the output.

1. `node tools/gloop/check.mjs --all` is green and wrote a stamp. Gate levels: `fast`, `heavy` (slow, no
   simulator or emulator: the website's end-to-end gate) and `device` (simulator or emulator only). On a
   machine nobody watches, start it with `GLOOP_EMU_ARGS=-no-window` (`references/app.md` §5).
2. One deliberately broken run is red: change an assertion, run that gate, see red, see
   `node tools/gloop/stamp.mjs verify` exit 1, revert, see it exit 0.
3. `node tools/gloop/go.mjs --what "test" -- echo deploy` prints `NOT RUN` and exits 3.
4. `node tools/gloop/features.mjs status` runs (no features yet).
5. `docs/setup.md` lists the pending owner steps (`node tools/gloop/setup.mjs pending`).

If a gate cannot run because the machine lacks something, that is red. Say what is missing; do not mark the
skeleton as proven and do not remove the gate. A real red is never rerun in the hope that it passes.

### 8. Hand over

Commit. Tell the user in a few lines: what was installed, what is proven **locally**, that nothing is
deployed yet, which owner steps are pending and which one to do first, and that the next request ("here are
the features", "build X") is handled by `gloop-feature`.

## Pieces and their triggers

Install a piece when its trigger is observable, not earlier (`node <skill>/scripts/gloop.mjs list`).

| Piece | Install when |
|---|---|
| `core`, `features` | day 0 |
| `ios`, `android`, `web`, `backend` | day 0, for the surfaces the product has |
| `fixture` | a client talks to a backend (the app pieces pull it in) |
| `parity` | the second native platform gets its first user-visible behaviour |
| `spec` | the project has a written spec (then on day 0), or a bug came back that a test should have caught |
| `testdb` | the owner or a feature is about to write the first migration (install it before the migration file exists, so the migration is proven from an empty database) |
| `ledger` | the first function, Worker or migration is about to be deployed |
| `milestones` | more than about ten features, or more than one session working at a time |
| `release` | the first release of anything is planned |
| `release-ios`, `release-android` | the first store upload is scheduled |
| `ci` | the repository is on GitHub |
| `nightly` | landing runs only path-selected gates, so nothing runs every gate regularly |

Procedures with a trigger and no script are in the references: remote minimum version and forced update,
crash reporting, store-readiness timeline (`app.md` §9, `owner-steps.md`); observability, usage watchers, the
expiry register for credentials and the first-deploy skeleton (`web.md`, `backend.md`).

## Another stack

The engine, the feature loop and the release procedure do not depend on the stack; the template pieces do.
For Expo / React Native or Flutter do not install `ios`, `android` or `parity`; for another backend or host
leave out the parts the reference names. Write the gate entries by hand from `references/app.md` §8,
`references/web.md` "Another host" and `references/backend.md` "Another backend host". None of those entries
were run; say so to the owner and expect the first feature to pay for making them green.

## Add a piece later, and upgrade

```bash
node <skill>/scripts/gloop.mjs add <piece>      # then: doctor.mjs --allocate, the piece's proof commands
node <skill>/scripts/gloop.mjs upgrade --dry-run
node <skill>/scripts/gloop.mjs upgrade
node tools/gloop/check.mjs --all                # after either
```

After `add`: show the owner the new owner steps and record in `docs/decisions.md` the trigger you observed.
What the piece is for (the migration, the release) is then `gloop-feature`'s or `gloop-ship`'s work.
`upgrade` replaces engine files only, never seed files. It refuses when an engine file was edited in the project
and prints the difference: move that fix into the piece, add a test there, then upgrade (`references/pieces.md`).

## Take it off this machine

Only what this project created, by name; ask the owner first. Per surface: `bash apps/ios/scripts/teardown.sh all` and
`bash apps/android/scripts/teardown.sh all` (`references/app.md` §5), `bash tools/gloop/testdb.sh purge` (it keeps
a database image this project did not pull) and the website's build output (`backend.md`, `web.md`: "Take it off this
machine"). `node tools/gloop/doctor.mjs --resume` reports what is left. Never stop the Gradle daemon.

## Rules

- Do not initialise flywheel, session-relay or another tool that keeps its own progress files in a gloop
  repo. Status here is derived from git, and two stores disagree.
- Machine facts (hosts, addresses, ports, device names, account names, team ids, home paths) go in
  `gloop.local.json` only, never in a tracked file.
- Never read, copy, generate or print a key, keystore, token or password. Record where it lives; the owner
  puts it there.
- A rule added to `AGENTS.md` names the script or test that enforces it. A lesson becomes a test first.

## Checks before finishing

- The walking skeleton list in step 7 is all true, or you said plainly which item is not and why.
- You said "proven locally; nothing is deployed" and did not call day 0 a release.
- `git status` shows no credential file and `gloop.local.json` is ignored.
- The owner has the pending owner steps and the next command.
