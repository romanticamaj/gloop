# Changelog

Each piece also has its own version in its `piece.json`; `gloop.mjs upgrade` uses those to tell a project
what moved.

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
