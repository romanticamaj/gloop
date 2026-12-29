# gLoop

[![test](https://github.com/romanticamaj/gloop/actions/workflows/test.yml/badge.svg)](https://github.com/romanticamaj/gloop/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![agents: Claude Code · Codex · Gemini CLI](https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Gemini%20CLI-8A2BE2.svg)](#install)

[繁體中文](README.zh-TW.md)

**Three skills that let a coding agent start a product and keep building it for weeks: a mobile app, a
backend and a website, with tests the agent can run unattended, a feature loop that survives a dead session,
and deploys that run only after you say go.**

gLoop is not a framework your app depends on. The skills install plain scripts into your repository
(`tools/gloop/`), and from then on the repository checks itself: one command decides which tests a change
needs, a stamp records that this exact tree passed, and what is done is read from git, not from a status file
someone forgot to update.

It is distilled from three shipped projects: a pair of native apps with a device test harness, a website and
backend deployed from command-line tools, and a long multi-feature build driven by manifests.

```mermaid
flowchart LR
  A[Day 0<br/>questions, scaffold,<br/>one green test per surface] --> B[Features<br/>manifests whose acceptance<br/>items name tests]
  B --> C{Feature loop}
  C --> C1[plan] --> C2[failing test] --> C3[build] --> C4[check + stamp] --> C5[independent review] --> C6[land]
  C6 --> C
  C6 --> D[Release check<br/>go / no-go summary]
  D --> E[Your go] --> F[Deploy or upload] --> G[Check what is live]
```

## Install

Install once per coding agent. The skills are the same files everywhere.

**Claude Code**

```text
/plugin marketplace add romanticamaj/gloop
/plugin install gloop@gloop
```

**Codex**

```bash
codex plugin marketplace add romanticamaj/gloop
codex plugin add gloop@gloop
```

Start a new session afterwards. `/skills` lists the three skills; you can also just say what you want.

**Gemini CLI**

```bash
gemini extensions install https://github.com/romanticamaj/gloop
```

**Cursor, OpenCode, GitHub Copilot, and other agents that read Agent Skills**

```bash
npx skills add romanticamaj/gloop
```

This copies the three skill folders into the agent's skills directory.

Then say what you want: "start a new app with a backend and a website", "build the next feature",
"is it safe to release?".

Requirements: Node 20 or newer (22.18 or newer for the `backend` piece's function tests), git, bash. macOS for the iOS, store and nightly pieces.

## What each agent gets

The skills work in any agent that reads Agent Skills. The safety net around deploys depends on what the agent
lets a project hook do.

| | Claude Code | Codex | Gemini CLI | Other agents |
|---|---|---|---|---|
| The three skills | plugin | plugin | extension | `npx skills add` |
| Project rules the agent reads | `CLAUDE.md` → `AGENTS.md` | `AGENTS.md` | `GEMINI.md` → `AGENTS.md` | `AGENTS.md` |
| A deploy typed directly is blocked by the project hook | yes | yes, once you trust the project and then the hook (`/hooks`) | yes, in a trusted folder | no |
| How a deploy gets your consent | the agent runs the go line and you answer the permission prompt | you run the go line in your own terminal | you run the go line in your own terminal | you run the go line in your own terminal |
| Seen working in a live session | the hook and the held go | the hook blocking a push | not yet | not yet |

Outside Claude Code a hook cannot put a permission prompt in front of you, so gLoop does not let the agent run
a go there at all: the hook refuses the line and so does the script. That is slower by one paste and never
runs a deploy you were not asked about. Each project gets a `docs/agents.md` that tells the agent this.

## The skills

| Skill | You say | It does |
|---|---|---|
| `gloop` | "start a new app", "scaffold the backend", "add the test database", 「開新專案」 | Asks the day-0 questions once, checks the machine, installs the pieces the product needs, and proves a walking skeleton: one test per surface, green through one command |
| `gloop-feature` | "here are the features", "build the next one", "fix this bug", "continue", 「做下一個功能」 | Turns a list into feature manifests whose acceptance items name tests, builds one feature at a time (test first, independent review, landing on the integration branch), and resumes from what is on disk |
| `gloop-ship` | "release the site", "deploy the function", "ship to TestFlight", 「上架」 | Release check, a generated go/no-go summary, consent-gated deploys and uploads, the check after the deploy, rollback |

## What ends up in your repo

The skills install **pieces**: scripts under `tools/gloop/`, a `gates.json` table that maps changed paths to
the checks they need, app and site skeletons, and short docs. The repo then works without the plugin, and CI
runs the same scripts.

| Idea | Where it lives |
|---|---|
| One command decides what to run and whether the change is good | `node tools/gloop/check.mjs --changed` |
| "Checked" means this exact tree, not a memory of a green run | stamps keyed by tree hash, `stamp.mjs verify` |
| A test that hangs is killed, not waited on; two agents do not fight over one simulator | watchdog and locks around every gate |
| Anything that leaves the machine needs the owner's go | `go.mjs`, a guard hook for the usual direct spellings, and each deploy script checks its own go |
| What is done is read from git, not from a file someone forgot to update | `features.mjs status`, `features.mjs handoff` |
| Setup facts only the owner can supply are listed, in order, with lead times | `docs/setup.md`, `setup.mjs pending` |
| A rule in the agent's instructions names the script or test that enforces it | `AGENTS.md`, checked by the `meta` gate |

Pieces are added when their trigger appears, not on day 0.

| Piece | Added when | What it brings |
|---|---|---|
| `core` | day 0 | Check runner, stamps, watchdog, locks, consent gate, guard hook, machine check, worktrees, `AGENTS.md` |
| `features` | day 0 | Feature manifests, status derived from git, run records, a generated handoff |
| `ios` | the product has an iOS app | SwiftUI + XcodeGen skeleton, its own simulators, unit and UI test runners that fail on zero tests; the same UI tests on a real iPhone or iPad, once you switch that on and one is attached |
| `android` | the product has an Android app | Compose skeleton, its own emulators on fixed ports, unit and UI test runners; the same UI tests on a real Android device, once you switch that on and one is attached |
| `web` | the product has a website | Next.js skeleton with a build fingerprint, a production-build browser check, a production check |
| `backend` | the product has a backend | Supabase layout, migration rules, one function split into wiring and a tested handler |
| `fixture` | a client talks to a backend | A local stand-in for the backend, with fault controls, for UI tests |
| `parity` | the second app platform gets its first behaviour | A table pairing each behaviour's iOS test with its Android test, and a check that blocks one-sided fixes |
| `spec` | the project has a written spec, or a bug came back that a test should have caught | Spec items with ids that each need a named test, a last gate that requires those tests to have actually run, and a learnings log every fix adds to |
| `testdb` | the first migration file exists | Disposable Postgres on a Docker context for migration and row-level-security tests |
| `ledger` | the first deploy is near | What is deployed against what the repo says, the deploy wrapper, production migration apply |
| `release` | the first release is planned | Release plan, release check, go/no-go summary, the website release script, rollback |
| `release-ios` | the first TestFlight upload is scheduled | fastlane lanes that reuse the machine's App Store Connect API key |
| `release-android` | the first Play upload is scheduled | fastlane lanes with a Play service account, version guard, release signing outside the repo |
| `milestones` | more than about ten features | Milestone manifests with human gates and exit criteria, a run plan |
| `ci` | the repository is on GitHub | One workflow that runs the fast gates on a pull request |
| `nightly` | landing runs only path-selected gates | A launchd job that runs every gate each night and writes a dated report |

`node <skill>/scripts/gloop.mjs list` shows every piece, its trigger and what it requires.

## What it is and is not

- **Stacks with templates:** native iOS (SwiftUI, XcodeGen) and native Android (Compose), Supabase, Next.js on
  Vercel. For another stack the engine, the feature loop and the release procedure still apply; you wire that
  stack's commands into `gates.json`.
- **Store uploads** use fastlane with an App Store Connect API key and a Play service account that already
  live on the machine, outside the repo. Submitting for App Store review and a Play production release stay
  manual in the web consoles.
- **"CD" here** is an agent on your Mac running gated scripts. Hosted CI runs the fast checks only; simulator
  and emulator checks are trusted through local stamps.
- **The guard hook is a seat belt.** It stops accidents; an agent that can edit files can get around it. The
  real boundaries are the permission prompt, branch protection on the production branch, and tokens that
  cannot do more than their job. The owner steps set those up. [SECURITY.md](SECURITY.md) says what counts as
  a hole.
- macOS for the app and store pieces.

## Verified, and not

Run on real tools while these skills were written (December 2026, Xcode 26.3, Android Gradle Plugin 9.2,
Node 22, Next.js 16): the iOS and Android skeletons build and pass their unit and UI tests on fresh phone and
tablet simulators and emulators; the website skeleton builds and passes its browser check; the test database
runs on a remote Docker host. Three fresh Claude Code agents, one after each round of fixes, each scaffolded a
four-surface product from the skill text alone, built and landed a feature, proved a first migration on the
test database, and were stopped by the release check when asked to release; a new session given only
"continue" resumed the feature in flight each time. Only the first of the three ran the simulator and
emulator checks; the other two stopped short of them.

In a live Claude Code session (headless, with Bash allowed) the guard hook blocked `fastlane beta` with its
message, and a `go.mjs --go` line was held for permission and did not run. A prompt being approved by a
person and the command then running was not observed; neither was the hook's behaviour in bypass mode,
which is why the hook refuses a go there.

Installing from this GitHub repository was run for real in Claude Code 2.1, Codex 0.172 and Gemini CLI 0.34,
each with an empty configuration, and with `npx skills add` into an empty project: the three skills are found
every time, and a project set up from the copy the skills CLI installs passes its own check. In a live headless Codex session the hook blocked
`git push origin main` with the guard's message, and the input Codex sent matched what the tests feed the
hook. Asked to run a go line, that Codex session declined by itself, citing the project's `AGENTS.md`, so the
hook's own refusal of a go is covered by tests only. In a Codex project that is not trusted yet the hook file
is not loaded at all: there a direct command ran. No live Gemini CLI session was run; its hook translation is
tested against the input its documentation describes. Nobody has built a feature or released anything with
these skills from Codex or Gemini CLI yet.

Not run against the real service: every fastlane lane that talks to Apple or Google, every command that
talks to a hosted Supabase, Vercel or Cloudflare project, the `ci` piece's workflow on GitHub's runners, and
the nightly job inside launchd. Those were
tested against stand-ins. Expect to fix small things on the first real upload and deploy, and move each fix
back into the piece.

## Working on gLoop itself

```bash
bash test.sh        # validates every piece and runs every self-test; no network, no devices, about five minutes
```

Every push runs the same suite on macOS and Linux with Node 20 and 22; tests that need macOS or a newer Node
skip themselves elsewhere.

Pieces live in `skills/gloop/assets/pieces/<piece>/`; the format is in
`skills/gloop/references/pieces.md`. A fix made in a project goes back into the piece with a test, then
`gloop.mjs upgrade` carries it to other projects. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
