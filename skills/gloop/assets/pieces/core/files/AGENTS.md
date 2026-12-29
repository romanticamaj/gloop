# {{APP_NAME}}

<!-- One or two sentences: what this product is and who it is for. -->

Setup state and owner steps are in `docs/setup.md`. A new session starts with
`node tools/gloop/doctor.mjs --resume` and `node tools/gloop/setup.mjs pending` (then `features.mjs handoff`, once that piece is installed).
Procedures are the skills of the `gloop` plugin (`gloop`, `gloop-feature`, `gloop-ship`): call them by name;
if they are not installed, `docs/setup.md` ("Where the procedures are") says how to go on from what is on disk.
Subagents get `docs/agent-rules.md`, not this file. In an agent other than Claude Code, `docs/agents.md` says what to read differently.

## Task → command

| Task | Command |
|---|---|
| What must run for my change | `node tools/gloop/check.mjs --changed --plan` |
| Check my change | `node tools/gloop/check.mjs --changed` (add `--level fast` while iterating) |
| Check everything | `node tools/gloop/check.mjs --all` |
| Was this exact tree checked | `node tools/gloop/stamp.mjs verify [--ref <rev>] [--plan-base <ref>]` |
| Deploy, upload, secret change | `node tools/gloop/go.mjs --go "<owner's words>" --what "<action>" -- <cmd>` as the whole command, with literal arguments. In Claude Code the permission prompt is the consent; in another agent the owner runs the line (`docs/agents.md`) |
| Machine health, missing local keys | `node tools/gloop/doctor.mjs` (`--allocate` picks free ports and device names) |
| Leftovers of a dead session | `node tools/gloop/doctor.mjs --resume` reports; add `--clean` only after reading the report |
| Work in isolation | `node tools/gloop/worktree.mjs new <name>` / `rm <name>` |
| A port, device name or id inside a script | `node tools/gloop/conf.mjs get [--local] <key>` |
| Owner steps | `node tools/gloop/setup.mjs pending` / `done <id>` |

## Who may do what

| Action | Rule |
|---|---|
| Edit code and tests, run gates, commit, merge a stamped tree into `{{INTEGRATION_BRANCH}}` | The agent, without asking. |
| Website release (move `{{PRODUCTION_BRANCH}}`), database migration on a real database, function or Worker deploy, secrets, store upload, push to real users, paid API | The owner's go for that one action: ask, then run it through `go.mjs --go`, and the owner answers the permission prompt (outside Claude Code the owner runs the line themselves). One go, one command. Nobody writes a go on the owner's behalf. |
| Website release without asking | Off by default. Only when the owner has set `release.webAutoRelease` to true by hand and written `YYYY-MM-DD webAutoRelease: approved` in `docs/decisions.md` (never you): `node tools/gloop/release-web.mjs release --expect <sha>` runs directly, without a prompt, when every check is green. Hotfix and rollback still ask. |
| Lower a threshold, skip or delete a test, change this table | The owner's ruling, recorded in `docs/decisions.md` first. |
| A post-deploy check is red | Stop and ask the owner. It does not roll back by itself. |
| Subagents | Never deploy, upload, push to production or touch secrets; they return `blocked`. |

## Branches

`{{INTEGRATION_BRANCH}}` is the default branch; work lands there. `{{PRODUCTION_BRANCH}}` is what the hosting
provider deploys; only the release procedure moves it, and only to a tree whose stamp covers the release gates.
What actually stops a wrong release is outside this machine: branch protection and the rights of the tokens (owner steps).

## Rules

- A deploy, upload, production push or secret change runs only through `go.mjs`. The hook catches the usual spellings by accident-proofing, it is not a lock; passing it does not make a command allowed. [enforced: tools/gloop/guard.mjs, tools/gloop/agent-hook.mjs, .claude/settings.json]
- A go line is the command itself: never a line in a script, a gate or an `npm run` target, and never in a session with prompts bypassed. go.mjs and the hook refuse those. [enforced: tools/gloop/go.mjs, tools/gloop/guard.mjs]
- Connector tools (`mcp__…`) of hosting services are for reading. A change goes through the CLI and go.mjs, so it is checked and logged. [enforced: tools/gloop/guard.mjs]
- Policy keys (`branches`, `guard`, `release.webAutoRelease`, `release.closedTracks`, `dockerHost`) and any line of `docs/decisions.md` that names `webAutoRelease` are the owner's to edit by hand; write `docs/decisions.md` with the file-editing tool, not from a shell. [enforced: tools/gloop/guard.mjs]
- A gate's result is its exit code. Red is not retried and not skipped; a missing tool is red. [enforced: tools/gloop/check.mjs]
- "Checked" means a stamp for the exact tree, not a memory of a green run. [enforced: tools/gloop/stamp.mjs]
- A commit that starts with `fix` touches a test, and a test file says what it protects in its first two lines. [enforced: tools/gloop/commit-check.mjs]
- A lesson becomes a test or a script check, then one line here at most. This file has a size budget. [enforced: tools/gloop/test/meta.test.mjs]
- Machine facts (ports, device names, hosts, accounts, home paths) live in `gloop.local.json`, never in tracked files or scripts. [enforced: tools/gloop/test/meta.test.mjs]
- Shell scripts write `${var}`, never `$var`. [enforced: tools/gloop/test/meta.test.mjs]
- Files under `tools/gloop/` are engine files: fix them in the gloop skill and upgrade, never here. [enforced: tools/gloop/test/meta.test.mjs]
- Commands that take a device or a heavy build run as gates in `gates.json`, so they get the watchdog and their locks. [enforced: tools/gloop/check.mjs]
- Do not initialise another long-running workflow tool with its own state files in this repo; status is derived from git. [unenforced {{TODAY}}]

## Installed pieces

<!-- gloop:pieces:start -->
<!-- gloop:pieces:end -->
