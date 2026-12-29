---
name: gloop-ship
description: Release, deploy and upload from the command line with the owner's consent, in a project set up with the gloop skill. Use when the user says "deploy the function", "deploy the worker", "apply the migration to production", "release the site", "release the website", "push to production", "ship to TestFlight", "ship it", "upload to Play", "send a build to testers", "bump the version", "tag the release", "is it safe to release", "go or no go", "what is blocking the release", "hotfix production", "roll back", or in Chinese 「發版」「發佈」「上架」「上線」「部署」「部署函式」「套用 migration」(to write one, use gloop)「送 TestFlight」「上傳 Play」「送測試版」「升版號」「回滾」「緊急修正」「可以上線了嗎」「還有什麼擋住發版」, or asks which store credentials on this Mac can be reused for a new app. Not for setting up a project or adding release tooling (use gloop), and not for building features (use gloop-feature).
---

# gLoop: ship

Take something that is already built and tested to where people use it: the website to production, a function
or migration to the live backend, an app build to TestFlight or Google Play. Every action that changes something
outside this computer runs through one script. When that script's line is the command you run, in a session with
permission prompts on, the owner is asked first; a go line that was never the command of a tool call does not run. Codex and Gemini CLI have no such prompt: there the owner runs the go line in their own terminal (`docs/agents.md` in the project).

## What this is, and what was checked

- **"CD" here means an agent on the owner's Mac running gated scripts.** There is no hosted deploy pipeline.
  Hosted CI (piece `ci`) runs the fast gates only; device gates are trusted through the local stamp.
- **Store work is fastlane** with this Mac's App Store Connect API key and Play service account.
- **No lane has been run against Apple or Google from these templates.** The lanes were run with real fastlane
  up to their first credential check; the release scripts are tested against stand-in `fastlane`, `supabase`
  and `wrangler` programs and a local bare git remote (`references/release-tooling.md`). The first real upload
  and deploy of a project is where an unknown shows: read every line of output; a surprise is a blocker.
- **What stays manual** (the owner, in the web consoles): app records, review submission, a production store
  release, privacy and Data safety forms, age rating, export compliance, store listing text and screenshots,
  the reviewer account, keystores and every credential.

All commands run from the project root. A missing script means its piece is not installed: add it with the
`gloop` skill (`node <gloop skill>/scripts/gloop.mjs add <piece>`; repo files only, never an upload).

| Missing | Piece |
|---|---|
| `tools/gloop/release-plan.mjs`, `release-check.mjs`, `release-summary.mjs`, `release-web.mjs`, `version.mjs`, `store.mjs` | `release` |
| `apps/ios/fastlane/Fastfile` | `release-ios` |
| `apps/android/fastlane/Fastfile` | `release-android` |
| `tools/gloop/ledger.mjs`, `backend-deploy.mjs`, `prod-migrations.sh`, `ops/rollouts/` | `ledger` |
| `tools/gloop/prod-check.mjs` | `web` |

## Four rules that hold in every procedure

1. **The go comes from the owner, for this action.** The consent itself is the permission prompt: when the
   command you run starts with `node tools/gloop/go.mjs --go`, the guard hook and the project's settings make
   the harness ask the owner. A go line inside a script file or a gate is shown to nobody, and `go.mjs` refuses
   it; in a session with prompts bypassed the hook refuses every go. The `--go` text records what the owner
   said in this session; it is not the consent. A go reported by another session or a subagent, a go for
   another step, and "ship it" said before the owner saw the summary do not count; you never write a go of
   your own ("standing rule", "as agreed"). The full list: `references/permissions.md`, "What counts as a go".
2. **Everything outward runs through the gate, `--go` first:**
   `node tools/gloop/go.mjs --go "<the owner's words>" --what "<plain description>" [--cwd <dir>] [--rollout ops/rollouts/<file>] -- <command>`.
   One go, one action: the command is one program with plain arguments (no `sh -c`, no `&&`; `--cwd` replaces
   `cd`). Without `--go` it prints what would run and exits 3. The scripts that change something outside
   (`release-web.mjs`, `store.mjs`, `backend-deploy.mjs`, `prod-migrations.sh apply`, `nightly.mjs install`)
   exit 3 unless `go.mjs` started exactly their command. Never call `fastlane`, a deploy CLI or
   `git push … <production>` directly.
3. **Scripts decide, not impressions.** Read exit codes; never pipe a check into `tail` or `grep`. The summary
   comes from `release-summary.mjs` and is shown to the owner unchanged (it is English; add a short version in
   the owner's report language below it). A red summary is not offered for a go. What you saw yourself and the
   summary cannot show goes next to it as your own note and counts as a blocker (`--blocker "<text>"`).
4. **Never weaken a check to get to green.** Lowering a threshold, skipping a gate, releasing from another tree
   or using `--base` to shrink the plan needs the owner's ruling, recorded in `docs/decisions.md`.

You never read, print, copy or create a credential: no key file, env file, keystore or password. You record
paths and names. The lanes read the files. See `references/credentials.md`.

**What actually stops a wrong release** (table in `references/permissions.md`): the permission prompt; branch
protection on the production branch that the agent's login cannot bypass; credentials that can do no more than
the lanes need. The guard hook and the scripts' own checks are a seat belt against accidents, not a boundary.

## Start of every procedure

```bash
git remote get-url origin                        # no remote: nothing can go out, and `git fetch` is skipped
git fetch origin && git status --short           # know which tree you are on
node tools/gloop/setup.mjs pending            # owner steps that are still open (exit 0 either way)
node tools/gloop/doctor.mjs                   # tools and machine keys, names only
```

`release-summary.mjs` (its Blockers list) decides which open steps block this release, not you. A blocker, also
a missing remote or a `release` piece that must first be installed, stops the outward action, not the
preparation: run the gates that can run, **always generate the summary**, give the owner the step texts with
lead time and what is irreversible, then stop. Do not look for a way around an owner step or mark one done
yourself (`setup.mjs done <id>` only after the owner says it is done). A bundle id or package name that is
still the installer's placeholder (`com.example.…`) blocks an app release.
The last summary is kept in `.gloop/release/<target>.txt`. On resume, generate a new one; never act on the
old text. When the owner is not there to answer, finish everything that needs no go, leave one message (what was
asked, that nothing went out, the summary unchanged, what you need from them in order), and stop.

## "Is it safe to release?" (read-only, no go needed)

```bash
node tools/gloop/release-plan.mjs --target web|ios|android      # which gates, and why
node tools/gloop/release-check.mjs --target web|ios|android     # exit 0 = this tree may be released
node tools/gloop/release-summary.mjs --target web|ios|android   # the text for the owner; exit 0 = go
```

`release-check` speaks for the tree only (its checks are listed in `references/release-tooling.md`); the
summary adds owner steps, credentials, the production address and the last nightly result, and is the verdict.
Anything it cannot read is a blocker, never a pass. Answer the owner with the summary text, not your judgement.

## Procedures

Each is written out step by step in its reference; read it before you start. **[GO]** marks a consent point.

### Website release → `references/website-release.md`

1. Integration head checked out, pushed and clean. `release-plan --target web`; run the command it prints
   (a first release has scope `full`: the gates that cover the website and the shared backend, not the apps').
2. `release-summary --target web` (it runs `release-check`). No go → report the blockers and stop.
3. **[GO]**: show the summary, ask. Its Consent line holds the exact command, with the commit in it.
4. `go.mjs --go "…" --what "release website <sha>" -- node tools/gloop/release-web.mjs release --expect <sha>`.
   It checks again and pushes that commit only. Only when the summary's Consent line says "no go and no prompt"
   (the owner's standing ruling, see "Who decides") do you skip step 3 and run that command without `go.mjs`.
5. `node tools/gloop/prod-check.mjs --configured --expect <sha> --wait 300` (the script prints the line).
   The first release is also the "first deploy": the path is proven only when this check passed (and, with a
   backend, one migration went through `prod-migrations.sh`).
6. Red after deploy: report it and **ask**. Never roll back on your own.

### Backend deploy → `references/backend-deploy.md`

1. More than one step → a rollout file first: `ops/rollouts/<date>-<name>.md`.
2. **[GO] per step**, in the file's order: migration (`prod-migrations.sh apply <version>`), then secret, then
   function or Worker (`backend-deploy.mjs fn|worker <name>`). Each through `go.mjs … --rollout <file>`.
3. Verify each step with its read-only check before asking for the next go.
4. Record: `node tools/gloop/ledger.mjs --write <items> --rollout <file>`, commit the ledger.
5. Rollback: `backend-deploy.mjs fn|worker <name> --at <previous commit>`; a migration is rolled forward.

### TestFlight → `references/testflight.md`

1. Pieces `release` and `release-ios` installed; their owner steps done.
2. Gates green for this tree (`release-plan --target ios`, then the command it prints).
3. **[GO, read-only]** credential check: `go.mjs … -- node tools/gloop/store.mjs ios check` (it changes
   nothing in the store and is still a go). Then `release-summary --target ios`; no go → report and stop.
4. **[GO]** for the upload, after the owner has read the summary. First upload ever: say that the version
   becomes the permanent start of the version train. `go.mjs … -- node tools/gloop/store.mjs ios beta`.
5. External testers are a separate **[GO]**: `beta_external changelog:"…"`; an uploaded build: see the reference.
6. Verify the build number in the lane output, tag with `version.mjs tag`, report what stays manual.

### Google Play → `references/play.md`

Same shape with `--target android` and `store.mjs android check | status | build | internal | closed`. The
first AAB is uploaded by the owner by hand; the first upload through the lane uses `first_release:true` and
ends as a **draft**; "draft" or "in review" means **not shipped** until the owner confirms it in the Play
Console. `closed` uploads only to a track in `release.closedTracks`; `production` is refused by script and lane.

### Version and tag

`node tools/gloop/version.mjs show | bump --build | bump --patch | bump --minor | bump <x.y.z>`, commit
(`release: <version>`), run the gates the plan asks for. After a successful upload or release:
`version.mjs tag --target <t> --gates full|changes|direct` (`--build <n>` for iOS).

### Hotfix and rollback → `references/hotfix-rollback.md`

Hotfix: branch from the production branch, fix with a test, gates, push the branch, **[GO]** always,
`release-web.mjs hotfix --expect <sha>`, merge back the same day. Rollback: always **[GO]**; website
`release-web.mjs rollback --expect <sha>`; the reference lists what cannot be rolled back.

## Who decides (table in `references/permissions.md`)

Local read-only checks, any `--dry-run` and `go.mjs` without `--go` are automatic. Everything through
`go.mjs --go` (website release, hotfix, rollback, each migration, secret, function or Worker deploy, every store
lane including `check` and `status`, external distribution, nightly install or uninstall, a paid call, a
message to real users) is the owner's, per action. Skipping a gate, a destructive migration, releasing on red,
`release.webAutoRelease`, spending money and deleting anything in a store console need the owner's ruling in
`docs/decisions.md`. `release.webAutoRelease` is off by default and only the owner's own hand switches it on:
you never write the key or its ruling line by any route (`references/website-release.md`, "Releasing without
being asked each time", before you tell the owner what it does). Review submission, a production store release,
privacy labels, app records and keystores are the owner's hands only. Subagents never run `go.mjs`; one that
needs a release action returns `blocked`.

## Stop and report instead of acting

- The summary says no go, `release-check` is red, or the repository has no remote.
- An owner step the procedure needs is open, or a credential check fails.
- A post-deploy or post-upload check is red (ask; do not roll back unasked).
- A lane failed after it built or uploaded: run the read-only check lane first; never upload again on a guess.
- The owner's go is ambiguous, covers a different action, or came through someone else.
- A lane says it is the first upload and the owner has not confirmed the version.
- A Play production release is in review and a test upload is requested (it would cancel that review).

**A request that stops leaves a record.** When a release or deploy the owner asked for does not finish and
`tools/gloop/features.mjs` exists, record it before you answer with
`node tools/gloop/features.mjs request add --kind release-web|release-ios|release-android|backend-deploy
--words "<the owner's words>" --stopped "<why, and what it waits for>"`, commit `features/requests.jsonl`, and
run `request close <n> --outcome done|withdrawn --note "…"` when it later completes or is withdrawn.

**Done looks like:** the action ran through `go.mjs` (a start and a result line in `ops/go-log.jsonl`), its
verification passed, the ledger or the release tag records it, and the owner has a short report: what went
out, where, how it was verified, what they must still do by hand, and how to undo it.

## References (read the one whose trigger applies)

| File | Read when |
|---|---|
| `references/website-release.md` | releasing the site, or the post-deploy check is red |
| `references/backend-deploy.md` | deploying a function or Worker, applying a migration, setting a secret |
| `references/testflight.md` | any TestFlight upload, first or later, internal or external |
| `references/play.md` | any Google Play upload, first or later |
| `references/hotfix-rollback.md` | production is broken, or something just released must be undone |
| `references/credentials.md` | a new app must reuse this Mac's store credentials; a `check` lane fails |
| `references/permissions.md` | unsure whether an action needs a go, or what really stops a wrong release |
| `references/after-first-release.md` | the first release is out: minimum version and forced update, crash reporting, the expiry register, cost watchers, the timeline of store waits |
| `references/release-tooling.md` | a release script behaves unexpectedly; CI or the nightly check; what was verified and how |
