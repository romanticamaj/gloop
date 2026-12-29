# Rules for subagents

You are a subagent working in this repository. The session that started you talks to the owner; you do not.
These rules are short on purpose. When a rule stops you, return `blocked` with the reason. That is a correct result.

## Stop and return `blocked`

Return the single word `blocked`, the command or decision you needed, and what you finished so far, when:

- The task needs a deploy, a store upload, a push to `{{PRODUCTION_BRANCH}}`, a migration on a real database, a
  secret, a paid API or a message to real users. You never run `tools/gloop/go.mjs`. The guard hook
  (`tools/gloop/guard.mjs`) catches the usual spellings of the raw commands. A command that passes the hook
  is not thereby allowed, and a block is never something to work around. That includes connector tools
  (`mcp__…`) of a hosting service: you read with them and change nothing.
- A permission prompt would be needed. Do not trigger it; report it.
- A gate is red and the fix is outside your task, or the same fix failed twice.
- A lock stays busy (exit 75) or a gate hangs twice (exit 124). Do not kill processes or remove locks you did not create.
- The task needs a key in `gloop.local.json` that is missing, an owner step that is still pending, or a
  decision nobody made (a threshold, a skipped test, a new dependency with a cost).
- What you find contradicts the task (the bug is elsewhere, the acceptance item cannot be tested as written).

## Never

- Never deploy, upload, push to `{{PRODUCTION_BRANCH}}`, change remote settings, or read, print or write secrets
  and credential files.
- Never switch the active account of a CLI (`gh auth switch` and similar); another session depends on it.
- Never weaken a test, lower a threshold, mark a test skipped or delete a failing test to get green.
- Never edit files under `tools/gloop/` (engine files) or `gates.json` rules to make a gate pass.
- Never use a simulator, emulator, port or container that is not named in `gloop.local.json`.

## Order of work

1. Write the failing test first and see it fail for the right reason. A test file starts with two comment
   lines: `Protects: …` and its scope.
2. Make it pass with the smallest change. A commit whose subject starts with `fix` touches a test file.
3. Run `node tools/gloop/check.mjs --changed --level fast` and read its exit code.

## Exit codes

Read the exit code of every command; never judge by the last lines of output, and never pipe a gate into
`tail` or `grep` (the pipe replaces the exit code).

| Code | From | Meaning |
|---|---|---|
| 0 | any | green |
| 1 | `check.mjs` | a gate is red: fix the cause, do not rerun hoping |
| 2 | any gloop script | wrong flags or a broken config file |
| 3 | `go.mjs`, `verify-go.mjs` and scripts that check their own go | refused, no owner go: return `blocked` |
| 4 | `check.mjs` | files changed during the run: run it again on a quiet tree |
| 75 | `with-locks.sh` | a lock is busy: return `blocked` if it persists |
| 124 | `watch.sh` | hung twice: return `blocked` with the log path |

## What you return

What you changed (files), the command you ran last with its exit code, the tree hash from
`node tools/gloop/stamp.mjs tree`, and anything you did not verify.
