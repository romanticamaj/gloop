## Features

- Start every session with `node tools/gloop/features.mjs handoff`, then `node tools/gloop/doctor.mjs --resume`, then `features.mjs next`; the handoff is generated from git and run records, so never write a handoff or progress file. [enforced: tools/gloop/test/features.meta.test.mjs]
- Features live in `features/<id>.json` and have no status field; `features.mjs status` derives it. [enforced: tools/gloop/test/features.meta.test.mjs]
- What to build now is `node tools/gloop/features.mjs next`: an owner's fix and a feature already in flight go before new work; among ready features the lowest `order` goes first. [unenforced {{TODAY}}]
- Every commit of a feature has `Feature: <id>` in its trailer block; the landing commit also carries `Stamp: <tree>` and the `features.mjs checklist <id>` output, checked with `features.mjs check-message`. [enforced: tools/gloop/features.mjs]
- Record each phase when you enter and leave it: `features.mjs phase <id> <plan|build|verify|fix|land> --start|--end`; after landing, `features.mjs cleanup <id>` removes the worktree and records the cleanup. [unenforced {{TODAY}}]
- A request that is not a feature (a release, a deploy, a setup task) and stops before it finishes is recorded with `features.mjs request add`; the handoff shows it until it is closed. [unenforced {{TODAY}}]
- An idea that is not yet a feature goes in `features/backlog.md`; the procedure for everything else is the `gloop-feature` skill. [unenforced {{TODAY}}]
