# Rollout: <name>

Copy to `ops/rollouts/<YYYY-MM-DD>-<name>.md`. One file per backend change that touches production.
Every step that changes production is run through `node tools/gloop/go.mjs --go "…" --what "…" --rollout <this file> -- <cmd>` (`--go` first).
A "go" covers one step. A "go" relayed by another agent or session does not count; only the owner's own words do.

- Change: <feature id or one sentence>
- Commit deployed: <sha on the integration branch>
- Oldest app version still in use: <version>. This change is compatible with it because: <reason>
- Kind of schema change: additive | expand (step 1 of expand-contract) | contract | destructive (owner's ruling and restore plan below)

## Steps, in this order

| # | Step (exact command) | Verify (read-only) | Roll back | Go: who, when, words | Result |
|---|---|---|---|---|---|
| 1 | `bash tools/gloop/prod-migrations.sh apply <version>` | `bash tools/gloop/prod-migrations.sh list` shows `<version>` applied; RLS smoke | forward-fix migration `<what it would do>` | | |
| 2 | set secret `<NAME>` (value piped, never typed into a command) | `supabase secrets list` shows the name | set the previous value again | | |
| 3 | `node tools/gloop/backend-deploy.mjs fn <name>` | health endpoint returns 200; `bash tools/gloop/fn-live-diff.sh <name>` | `node tools/gloop/backend-deploy.mjs fn <name> --at <previous commit>` (then no ledger write) | | |
| 4 | `node tools/gloop/ledger.mjs --write <items> --rollout <this file>` and commit | `node tools/gloop/ledger.mjs --check` exits 0 | | | |

## What breaks if the order is reversed

- Step 3 before step 1: <for example: the function calls a column that does not exist yet and returns 500 for every request>
- Step 3 before step 2: <for example: the function starts without its secret and rejects every caller>

## Destructive change only

- Owner's ruling (date, words):
- Restore plan (backup taken how, restore command, time it takes, tested on the test database: yes/no):

## Result

- Finished at:
- Post-deploy checks:
- Anything left open:
