# Changelog

Each piece also has its own version in its `piece.json`; `gloop.mjs upgrade` uses those to tell a project
what moved.

## 0.2.0

- Real devices. `ios` 0.2.0 and `android` 0.2.0 add the gates `ios-ui-device` and `android-ui-device`: the
  UI tests on the real phone or tablet attached to this machine. It is off until the owner switches it on for the machine
  (`iosDevice` / `androidDevice` in `gloop.local.json`); then `scripts/device.sh` finds the device, and with
  none attached (or a locked one) the gate is absent, not red. The test build has its own id (`<id>.dev`) beside
  the owner's app; Android reaches the fixtures through `adb reverse`, iOS over the local network. Owner
  steps `ios-device` and `android-device`. Tested against stub tools only: no build was installed on a device.
- Core 0.1.2: a gate may have a `when` probe (exit 1: what it tests on is not there, the gate is `absent`
  and not stamped; `stamp.mjs verify` needs such a gate only when it is named, or when its newest run on that
  tree, or on one that differs by gate-free paths only, was red). The machine keys that switch real-device tests on are the owner's, like `dockerHost`: the
  installer does not set them, the guard refuses an edit that changes them, and in a git worktree the
  scripts read them from the main checkout's machine file only. A release or a feature review does not wait
  for a real-device gate (`stamp.mjs verify --need … --when-ran <gate>`), and a red run of one stops it.
- New piece `spec`. Requirements are spec items with ids under `docs/spec/`; the gate `spec` is red while an
  item has no test (an acceptance item names it under `spec`) and is not marked `(later)`. The gate
  `spec-results` runs last in every check, reads what the test runners of that run reported (XCTest, Swift
  Testing, `node --test`, Playwright, Android instrumentation, the database tests, JUnit XML) and is red when
  a test named by an acceptance item, a learnings entry or a shared vector file was skipped or did not run.
  Every `fix` commit adds an entry to `docs/learnings.md` (`spec.mjs learn`): symptom, cause, the kind of
  mistake and the test, gate or rule that now stops that kind; or it carries `No-Learning-Reason:`.
- Core 0.1.1: a gate may be marked `"last": true` (it runs after all others, only when they are green), and
  `check.mjs` writes `.gloop/logs/run.json` and hands its path to every gate as `GLOOP_RUN`. A last gate's
  stamp entry lists the gate runs of its own run, and `stamp.mjs verify` counts it only for those. The budget for
  `AGENTS.md` in a new project is 170 lines (was 160); an existing project keeps its own
  `agentsMd.maxLines` and raises it itself if every piece is installed.
- The `branch-protection` owner step says that a private repository on GitHub's free plan cannot have branch
  protection, and what the choices are.
- Features 0.1.1: an acceptance item may list the spec items it proves (`"spec": ["AUTH-1"]`; a last part of
  `--accept` in `features.mjs add`).

## 0.1.0

First public version.

- Three skills: `gloop` (start a product, add pieces, upgrade), `gloop-feature` (features, the feature loop,
  milestone runs, resuming) and `gloop-ship` (release check, consent-gated deploys and store uploads,
  rollback).
- Sixteen installable pieces: `core`, `features`, `ios`, `android`, `web`, `backend`, `fixture`, `parity`,
  `testdb`, `ledger`, `release`, `release-ios`, `release-android`, `milestones`, `ci`, `nightly`.
- Installs as a Claude Code plugin, a Codex plugin and a Gemini CLI extension, and with `npx skills add` for
  other agents that read Agent Skills.
- Project rules are written to `AGENTS.md`; `CLAUDE.md` and `GEMINI.md` import it.
- The guard hook is wired for Claude Code, Codex and Gemini CLI. Outside Claude Code a go is run by the owner
  in their own terminal, because those agents give a hook no way to ask the owner.
