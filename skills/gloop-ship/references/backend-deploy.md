# Backend deploy

Read this before deploying a function or Worker, applying a migration to production, or setting a secret.

Production has no undo button, old app versions stay installed for months, and a site or app release that
depends on an undeployed backend breaks for everyone. So: write the order down first, one go per step, verify
each step, record what is deployed.

## Before the first step

1. The change is landed on the integration branch and its gates are green (migration rules, function unit
   tests, the test database when piece `testdb` is installed).
2. `node tools/gloop/ledger.mjs --pending` lists what the repo has that production does not. That is the
   work list.
3. **More than one step → rollout file first.** Copy `ops/rollouts/TEMPLATE.md` to
   `ops/rollouts/<YYYY-MM-DD>-<name>.md` and fill in: the commit, the oldest app version still in use and why
   this change keeps it working, the kind of schema change, the ordered steps with the exact command, the
   read-only verification and the rollback of each, and what breaks if the order is reversed. Commit it.
   A single function redeploy with no schema or secret change may go without a file.
4. Show the owner the file (or the single command). The owner's go is per step, not for the file.

Order when a change crosses layers: **migration → secret → function or Worker → (later, separately) client
release**. A function must tolerate the old schema until the migration is applied, and old clients must
tolerate the new server.

## Each step

For every row of the rollout file, in order:

1. **Consent point.** Ask for this step. Quote the command and say what it changes and how it is undone.
2. Run it through the gate (`--go` first), with the rollout file so the go is written into it:
   ```bash
   node tools/gloop/go.mjs --go "<owner's words>" --what "<step>" --rollout ops/rollouts/<file>.md -- <command>
   ```
   One go, one command: `go.mjs` refuses a shell (`sh -c`, `&&`) and a secret value on the command line. A
   command that must run in another directory uses `--cwd <dir>`, not `cd`.
3. Verify with the step's read-only check before asking for the next go. A failed verification stops the
   rollout: report, and ask whether to roll this step back or fix forward.

Commands of the default backend (Supabase functions and migrations, Cloudflare Workers); a project with another
backend has its own in `gloop.config.json` and the rollout file:

| Step | Command (after `--`) | Verify (read-only) | Roll back |
|---|---|---|---|
| Apply one migration | `bash tools/gloop/prod-migrations.sh apply <version>` | `bash tools/gloop/prod-migrations.sh list` shows it applied | a new forward migration; never edit an applied one |
| Set a secret | best: the owner runs it in their own terminal. Through the gate only in a form where the value is not on the command line: `supabase secrets set --env-file <a file the owner names> --project-ref <ref>`, or `wrangler secret put <NAME>` with `--cwd <worker dir>` (the value comes on stdin). You do not open that file | the secrets list shows the **name** | set the previous value again |
| Deploy a function | `node tools/gloop/backend-deploy.mjs fn <name>` | health endpoint answers; `bash tools/gloop/fn-live-diff.sh <name>` | `node tools/gloop/backend-deploy.mjs fn <name> --at <previous commit>` |
| Deploy a Worker | `node tools/gloop/backend-deploy.mjs worker <name>` | its health route answers | `node tools/gloop/backend-deploy.mjs worker <name> --at <previous commit>` |

`backend-deploy.mjs` is the one deploy command. For a function it runs
`supabase functions deploy <name> --project-ref <ref> --workdir backend --use-api` (the ref from
`gloop.local.json`; `--workdir` because the functions live under `backend/supabase/`; `--use-api` so no
Docker is needed), for a Worker `wrangler deploy` in its directory. It refuses source that is not committed
and pushed, and it checks its own go. Whether a function verifies the caller's JWT is set per function in
`backend/supabase/config.toml` (`verify_jwt`), reviewed like any change; never pass `--no-verify-jwt` by hand.
`--dry-run` prints the command and deploys nothing. `prod-migrations.sh apply` likewise checks its own go, and
applies only a migration file that is committed and is the same file as on the pushed integration branch.

The project ref and link directory are read from `gloop.local.json`; you do not type an account name or a
database password, and you never run `supabase link` inside the repo.

## After the last step

1. Record what is now deployed and commit it:
   ```bash
   node tools/gloop/ledger.mjs --write fn:<name> migration:<version> secret:<NAME> --rollout ops/rollouts/<file>.md
   node tools/gloop/ledger.mjs --check      # exit 0
   ```
   The ledger commit goes to the integration branch like any change (commit subject `ops(ledger): …`).
2. Fill in the Result section of the rollout file.
   After a **rollback** do not write the ledger: `ledger.mjs --check` then reports the item as changed and not
   deployed, which is true, and it blocks releases until the fix is deployed.
3. Report: what was deployed, each verification, what a rollback would be, and that a website or app release
   that waited on this is now unblocked (`release-check` reads the ledger).

## Rules

- A destructive migration (drops, rewrites, anything that loses data or breaks a deployed client at once) needs
  the owner's ruling and a tested restore plan in the rollout file before the first go.
- A manual call to a production endpoint that sends something to users (push, mail) is a per-action go, and
  only in a dry-run or a named-recipients form.
- A paid API call states the expected cost first and needs its own go.
- "Deployed by hand and not recorded" is invisible to the ledger: when in doubt run `fn-live-diff.sh` and
  `prod-migrations.sh list` (read-only) before releasing anything that depends on the backend.

## When it stops before it is done

The owner asked and it did not finish (no go, an open owner step, a red check): if `tools/gloop/features.mjs`
exists, run `node tools/gloop/features.mjs request add --kind backend-deploy --words "<the owner's words>" --stopped "<why>"`,
commit `features/requests.jsonl`, and `request close <n> --outcome done` once it has gone out and is verified.
