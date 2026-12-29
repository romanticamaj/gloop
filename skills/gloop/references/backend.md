# Backend pieces (`backend`, `testdb`, `ledger`)

Read this when the product gets a backend, before the first migration, before any backend deploy, and when a
backend gate is red. The website is in `web.md`.

## What each piece installs

**`backend`** (trigger: the product has a backend)

| Path | Kind | What it is |
|---|---|---|
| `backend/supabase/config.toml` | seed | CLI settings only: no keys, no project ref; the repo is never linked |
| `backend/supabase/migrations/`, `MIGRATIONS.md` | seed | migration directory and its rules |
| `backend/supabase/functions/health/{index.ts,handler.ts,secrets.json}`, `_shared/http.ts` | seed | one Edge Function: `index.ts` wires, `handler.ts` is pure and tested in Node, `secrets.json` lists the env names it needs |
| `backend/test/health.test.mjs` | seed | handler unit test (Node 22.18 or newer imports `.ts` directly) |
| `backend/test/guards.test.mjs`, `tools/gloop/backend-guards.mjs` | engine | guards: migration names, unique versions, order, kind header; Node-only globals in edge code; `secrets.json` equals the names the code reads |

Gate `backend-unit` (fast); path rule `backend/**`.
Worker variant, not installed by default: `assets/pieces/backend/variants/worker/` in the skill. Its README says
what to copy and which gate to add. Use it when the product needs a gateway, a cron trigger or static assets on Workers.

**`testdb`** (trigger: the first migration is about to be written; install it before the file exists)

| Path | Kind | What it is |
|---|---|---|
| `tools/gloop/testdb.sh` | engine | `run`, `up`, `migrate`, `test`, `psql`, `applied`, `url`, `status`, `down` |
| `tools/gloop/testdb-bootstrap.sql` | engine | roles `anon`/`authenticated`/`service_role`, `auth.uid()`, `auth.role()`, `auth.jwt()`, minimal `auth.users`, the applied-versions table, test helpers in schema `tests` |
| `backend/supabase/tests/000_rls_example.sql` | seed | working RLS test to copy |

Gate `testdb` (fast, lock `testdb`) runs `testdb.sh run`; path rules: migrations, SQL tests, the script itself.
Machine file keys: `dockerContext`, `dockerHost`, `testdbAllowEndpoints`, `testdbPort` (allocated by
`doctor.mjs --allocate`). See "Docker host" below.

**`ledger`** (trigger: the first function, Worker or migration is about to be deployed)

| Path | Kind | What it is |
|---|---|---|
| `tools/gloop/ledger.mjs` | engine | `--check`, `--write <item>… [--rollout <file>]`, `--pending`, `--list`; ledger file `ops/backend-deployed.json` |
| `tools/gloop/fn-live-diff.sh` | engine | downloads deployed functions and diffs them with the repo (read-only) |
| `tools/gloop/prod-migrations.sh` | engine | `list` (read-only three-way compare) and `apply <version>` |
| `ops/rollouts/TEMPLATE.md` | seed | rollout file: ordered steps, failure mode when reversed, who said go, result |

Machine file keys: `supabaseProjectRef`, `supabaseLinkDir`. No gate: the ledger is checked at release, because
on a feature branch "changed and not deployed yet" is the normal state.

## Test database: what it covers

`bash tools/gloop/testdb.sh run` starts `<slug>_testdb` on the Docker context from the machine file, loads the
bootstrap SQL, applies every migration in version order (one transaction per file, version recorded like the
hosted runner does), runs every `backend/supabase/tests/*.sql` inside `begin … rollback`, and removes the
container in an exit trap. Everything goes through `docker exec -i … psql`; no local `psql` is needed.

- Covers: migrations apply cleanly from zero and in order; RLS policies as `anon`, `authenticated` with a given
  `sub` and extra claims, and `service_role`; SQL functions; constraints and triggers.
- New tables in `public` get every right for `anon`, `authenticated` and `service_role` (the bootstrap sets
  the same default privileges as the hosted platform). With row level security on, an `update` or `delete`
  that no policy allows changes 0 rows and is **not** an error: assert it with `tests.affected(…) = 0`.
  `tests.denied(…)` is for a statement that must fail (an insert against `with check`, or a right the
  migration revoked); on an allowed statement it reports `statement was allowed`.
- Does not cover: the auth service (sign-up, tokens, OAuth), the edge runtime (functions are tested through
  their `handler.ts` in Node only), storage, realtime, `pg_cron`, vault, `pg_net`, and privilege differences of
  the hosted `postgres` role (in the default image the migration role is a superuser).
- Default image `postgres:17-alpine`. When migrations need Supabase-only extensions or schemas, set in
  `gloop.config.json`: `"testdb": {"image": "<supabase postgres image>:<tag>", "adminUser": "supabase_admin"}`.
  Migrations then run as the non-superuser `postgres`, as in production. Both were run (see "What was verified").
- Guard: every command first checks that the Docker endpoint of the context is listed in
  `testdbAllowEndpoints`, that it does not look like a hosted database provider, that the container name starts
  with `<slug>_testdb`, and that an existing container carries the labels the script sets. The script takes no
  database URL, so it cannot be pointed at production.
- No Docker context, no allow-list or no Docker CLI is exit 1 with the missing key named. In CI, write a
  `gloop.local.json` naming the runner's own context (`default`) and its endpoint.
- Tests that need TCP: `testdb.sh up`, then `testdb.sh url` prints a URL on `dockerHost:testdbPort`, then
  `testdb.sh down`. The URL contains the container's password (random per container, worthless after
  `down`); pass it to the test in an environment variable and do not paste it into a file or a report.
- `testdb.sh status` is read-only: it says whether the context is allowed, whether `dockerHost` resolves, and
  lists this project's test containers (or says there are none).
- `testdb.sh purge` removes this project's test containers, and the test image only when this project's `up`
  pulled it (recorded in `.gloop/testdb/pulled-images`). An image that was on the Docker host before is
  kept, and the command says so: other projects may use it.

### Docker host

Three keys in `gloop.local.json` (untracked; never in a tracked file, a commit message or a report):

```json
{ "dockerContext": "<context name>", "dockerHost": "<address>", "testdbAllowEndpoints": ["<endpoint>"] }
```

| Key | What it is | How to find it |
|---|---|---|
| `dockerContext` | the name of the Docker context whose daemon runs test containers | `docker context ls` |
| `testdbAllowEndpoints` | the endpoints `testdb.sh` may create and delete containers on | the DOCKER ENDPOINT column of that context, copied exactly (`unix:///var/run/docker.sock`, `ssh://<alias>`) |
| `dockerHost` | the **address** where a port published by that daemon is reachable from this machine: a DNS name or IP, nothing else | local daemon: `127.0.0.1`. Context over `ssh://<alias>`: the `hostname` line of `ssh -G <alias>`, not the alias itself (an ssh alias is not a DNS name) |

The owner names the context; the agent then writes two keys with
`node <skill>/scripts/gloop.mjs set --local dockerContext=<name> testdbAllowEndpoints=<endpoint>`.
`dockerHost` is refused by `set --local` (the guard reads it as policy: a database at that address counts as
local), so the owner writes that one line into `gloop.local.json` by hand.

`testdb.sh` refuses a `dockerHost` that has a scheme, user, port or path, or that does not resolve, and says
which. `node tools/gloop/doctor.mjs --probe` resolves it and tries the port. `dockerHost` is only needed
for tests that connect over TCP; the `testdb` gate itself talks through `docker exec`.
The Docker host's firewall may block the published port: that is the owner's to open.

RLS test rule: every "sees nothing" assertion is paired with a positive control (the service role sees the
rows). Without it a missing grant or an empty table also reads as "denied".

## Migration rules

Full text: `backend/supabase/MIGRATIONS.md`. Enforced by `backend/test/guards.test.mjs`:
14-digit UTC version, unique, sorting after every version the ledger records as applied; header
`-- kind: additive|expand|contract|destructive` and `-- old-clients:`; drops and rewrites refused in
`additive`/`expand`; `destructive` needs `-- ruling:` (the owner's words and date) and `-- restore:`;
`contract` needs `-- after:`. Not enforceable by a scan and therefore on you: the `old-clients` reason must be
true for the oldest app version the owner named (owner step `backend-oldest-client`).

## A change that spans migration + function + client

1. Write the migration (header included). `check.mjs --gate backend-unit`.
2. Write the RLS test. `check.mjs --gate testdb` green.
3. Function: logic in `handler.ts` with its Node test; new env names into `secrets.json`.
4. Client (app or site) tolerates "endpoint or column not there yet". Contract example and fixture if the fixture piece is installed.
5. Land on the integration branch through the feature loop. Nothing is deployed yet.
6. Copy `ops/rollouts/TEMPLATE.md` to `ops/rollouts/<date>-<name>.md`; fill the steps and "what breaks if reversed". Commit.
7. **Consent 1**: apply the migration. Verify.
8. **Consent 2** (only when a new secret is needed): set the secret. Verify the name is listed.
9. **Consent 3**: deploy the function. Verify health and live diff.
10. `ledger.mjs --write … --rollout <file>`, commit the ledger. `ledger.mjs --check` exits 0.
11. Client release: its own consent (website: `web.md`; apps: the ship skill).

One go covers one step. A go relayed by another agent does not count. Subagents never run `go.mjs`; they return `blocked`.

## Deploy commands

Every line is run as `node tools/gloop/go.mjs --go "<owner's words>" --what "<action>" --rollout ops/rollouts/<file> -- <cmd>`.
`--go` is the first argument. Without it the script prints the command and exits 3. Every go produces a
permission prompt the owner answers; the `--go` text is the record of what they said. In a session that runs
with permission prompts bypassed there is no human in the loop: do not deploy from such a session. `go.mjs`
runs one program with plain arguments: no `sh -c`, no `cd … &&` (use `--cwd <dir>`), no secret value on the
command line. A direct call of a listed deploy command is caught by the guard hook, which is a seat belt
against accidents and not a boundary.
`<ref>` is `supabaseProjectRef` from `gloop.local.json`.

| Action | `<cmd>` | Verify (read-only) | Roll back |
|---|---|---|---|
| Deploy a function | `supabase functions deploy <name> --project-ref <ref> --workdir backend --use-api` | `curl -fsS https://<ref>.supabase.co/functions/v1/<name>` answers 200; `bash tools/gloop/fn-live-diff.sh <name>`; then `ledger.mjs --write fn:<name>` | deploy the same function from a worktree of the previous commit, through `go.mjs` |
| Deploy a Worker | `npx wrangler deploy`, with `--cwd backend/workers/<name>` before the `--` | `curl -fsS https://<worker domain>/health`; then `ledger.mjs --write worker:<name>` | `npx wrangler rollback` with the same `--cwd`, through `go.mjs` |
| Apply a migration | `bash tools/gloop/prod-migrations.sh apply <version>` | `bash tools/gloop/prod-migrations.sh list`; then `ledger.mjs --write migration:<version>` | none automatic: a forward-fix migration; for `destructive`, the restore plan in the rollout file |
| Set a function secret | `supabase secrets set --env-file .gloop/secrets/.env.<NAME> --project-ref <ref>` | `supabase secrets list --project-ref <ref>` shows the name; then `ledger.mjs --write secret:<NAME>` | set the previous value the same way |

Set a Worker secret (the value comes from the owner's file, never from the command line):

```bash
node tools/gloop/go.mjs --go "<owner's words>" --what "set Worker secret <NAME>" --cwd backend/workers/<name> -- \
  npx wrangler secret bulk ../../../.gloop/secrets/.env.<NAME>
```

Verify with `npx wrangler secret list` in the Worker's directory; roll back by putting the previous value.
Always name the function: `functions deploy` without a name deploys all of them.

Secret values: the owner writes `<NAME>=<value>` into `.gloop/secrets/.env.<NAME>` (untracked; reading
`.env.*` files is denied to the agent). A generated shared secret never passes through the conversation:
the owner runs this in their own terminal (the agent does not, because it would see the value's file):
`(umask 077; mkdir -p .gloop/secrets; printf '<NAME>=%s\n' "$(openssl rand -hex 32)" > .gloop/secrets/.env.<NAME>)`.
With this procedure a value never appears in a command line, so it is not written to `ops/go-log.jsonl`. (A value that is typed on a command line anyway is refused or logged as `***`; the text given to `--go` and `--what` is logged as written, so no value goes there either.) The project ref does appear
there; if the repository is public and you mind, keep `ops/go-log.jsonl` out of the public remote.

Production migrations use one path: the CLI's management API (`supabase db query --linked`) from a link
directory outside the repo (`supabaseLinkDir`, owner step `ledger-link-dir`). No database password is handled.
`apply` refuses a version that is already applied (no-op), one that sorts before an applied version, and one
that skips an earlier unapplied file; it wraps the file and the version row in one transaction and then
confirms the version is listed. It cannot run statements that are not allowed inside a transaction.

## Ledger

`ledger.mjs --check` exits 1 when: a function's import closure or a Worker (entry closure, `wrangler.toml`,
assets directory) differs from what was recorded at its last deploy; a migration file is not recorded as
applied, was edited after it was applied, or is recorded but gone; a secret name in a `secrets.json` is not
recorded as set. `--write` refuses items with uncommitted changes, so the recorded commit contains what was deployed.
The ledger sees "changed and not deployed". "Deployed and not recorded" is seen by `fn-live-diff.sh` and
`prod-migrations.sh list`; both need the owner's CLI sign-in and are exit 1 without it.

## Recorded incident classes and what enforces them

| Incident class | Enforced by |
|---|---|
| Site gates green while functions/Workers in the branch were never deployed | `tools/gloop/ledger.mjs --check` in the release procedure |
| A function deployed by hand and never recorded | `tools/gloop/fn-live-diff.sh` |
| Shared `_shared` file changed, one dependent function never redeployed | `ledger.mjs` hashes each function's import closure |
| Stale files from one download compared against the next function | `fn-live-diff.sh` uses one directory per function |
| Two branches took the same migration version | `backend/test/guards.test.mjs` |
| A global `Buffer` passed every test and failed in the edge runtime | `backend/test/guards.test.mjs` (static scan). The reference project also ran the function with the global removed; add that to a handler test when a function handles binary data |
| A function deployed before its migration, or two sides of a shared secret out of step | `ops/rollouts/` file (unenforced text); `prod-migrations.sh` enforces migration order only |
| A function needed a secret nobody had set | `secrets.json` guard + `ledger.mjs` secret items |
| Function CORS allow-list missed preview origins | pattern and test in `functions/health` (`originAllowed`); for your own functions: unenforced |
| Tests wrote to production tables; a smoke silently skipped for weeks when keys were missing | `testdb.sh`: container-only target, allow-list guard, missing context is red |
| An edited or out-of-order migration reached production | guards (order against the ledger), `ledger.mjs` (edited after apply), `prod-migrations.sh apply` (order against production) |
| Old app versions broke on a schema change | `-- kind`/`-- old-clients` header rules; the truth of the reason is unenforced |
| Ops script run with a mistyped flag did something else | every script exits 2 on unknown arguments (self-tests) |
| A write command silently recorded nothing for an unknown item | `ledger.mjs --write` exits 2 for an item that is not in `--list` |
| CRLF checkouts produced different hashes | `ledger.mjs` normalises line endings before hashing |
| An interrupted `wrangler login` left its callback port busy | unenforced: the owner signs in; if a later login fails, look for the leftover process |
| Credentials that expire without notice (tokens, sign-in client secrets) | unenforced: the expiry register below |
| Scheduled jobs carried their key inside a migration | unenforced: rule in `MIGRATIONS.md` |

("The reference project" is the shipped product these rules were recorded in.) Not ported from it: the "bundle is byte-identical, update the ledger without deploying"
shortcut for Workers (it needs the bundler that ships with wrangler), free-tier usage watchers, and smoke
tests against production with throwaway accounts. The test database replaces the last one for SQL-level
behaviour; nothing here tests a deployed function against real auth.

## Another backend host

| Piece part | With Supabase (default) | Without it |
|---|---|---|
| Migrations directory, naming and kind rules, `testdb` | as installed | unchanged for any Postgres (the bootstrap roles are harmless); point `backend.migrationsDir` and `testdb.migrationsDir` at your directory |
| `prod-migrations.sh` | management API through the CLI | Supabase-only. Replace with your migration tool run through `go.mjs` (for Fly.io Postgres: `fly proxy` plus the tool; the database URL stays in an untracked env file). Keep the three checks: already applied, order, verify after |
| Edge Function + `fn:` ledger items + `fn-live-diff.sh` | as installed | Cloudflare Workers: use the Worker variant; `worker:` items work as they are. Fly.io or another container host: the ledger has no item kind for a container app. Give the service a `/version.json` and check it with `prod-check.mjs <service url> --expect <sha>` |
| Node-globals guard | edge runtime | keep for Workers; set `backend.functionsDir` to a directory that does not exist to switch it off for a Node server |
| Guarded commands | `supabase …`, `wrangler …` | add your host's deploy and secret commands (`Bash(fly deploy *)`, `Bash(fly secrets set *)`) to `permissions.ask` and `tools/gloop/guarded.json` |

Gate entries for a backend that is not Supabase (do not install `backend`; keep the names so the path rules
and the release check read the same). `<your test command>` must exit non-zero when zero tests ran:

```json
"backend-unit": { "cmd": "<your test command, for example: npm --prefix backend test>", "level": "fast", "stallSec": 300, "maxSec": 900 },
"testdb":       { "cmd": "bash tools/gloop/testdb.sh run", "level": "fast", "locks": ["testdb"], "stallSec": 300, "maxSec": 900 }
```
```json
{ "match": "backend/**", "gates": ["backend-unit"] },
{ "match": "backend/<migrations dir>/**", "gates": ["testdb"] }
```

`testdb` is the installed piece's own entry and works for any Postgres; write it by hand only if you do not
install the piece. These entries were not run for another backend.

## Procedures with a trigger (no script)

### Expiry register

Trigger: the first credential or approval with an end date (an API token, a sign-in client secret, a push
certificate, a store agreement, a domain). Keep one table in `docs/setup.md` under "Expiry register": what it
is (a name, never the value), where it lives, who renews it, the end date, and what breaks when it lapses.
At every session start `features.mjs handoff` shows `docs/setup.md`'s pending steps; add an owner step with
`setup.mjs add` dated 30 days before each end date so it appears there. Nothing reads the table by script.

### Usage watchers

Trigger: the first free-tier or plan limit that would stop the backend or cost money (database size, egress,
function invocations, auth e-mails, paused-when-idle projects). The owner turns on the provider's spend cap
and usage e-mail and records the limit and the alert address in `docs/setup.md`. The agent does not sign in
to a billing page. A project that pauses when idle gets a line in the expiry register.

### Observability

Trigger: before the first production deploy. Decide where function logs are read and for how long they are
kept; every function logs one line per request with the function name and commit, and no secret or personal
data; `/health` answers without a database call. An error service is an owner step. Not run here.

### First-deploy skeleton

The done-criterion of the first backend release (in `gloop-ship`), not of day 0: one migration applied
through `prod-migrations.sh apply`, the `health` function deployed and answering 200, both written to the
ledger, `ledger.mjs --check` exits 0. Day 0 proves `backend-unit` locally and nothing else.

## Take it off this machine

`bash tools/gloop/testdb.sh purge` (this project's test containers; the test image only when this project
pulled it to the Docker host, otherwise it is kept and the command says so). Nothing of the backend piece
lives outside the repository.

## What was verified

Verified on 2026-12-28 in a sample project installed with the real installer (macOS, Node 22.22, bash 3.2):

- Test database on a remote Docker context over SSH (amd64 host, Docker 24): `up` 4 to 5 s, `migrate` 0.5 s,
  `test` 0.6 s, whole `run` 6 to 8 s with `postgres:17-alpine` (first pull 23 s); 12 s with the Supabase Postgres
  17.6 image and `adminUser: supabase_admin`. RLS tests green; a migration that opened a policy to everyone
  turned the test red (`got 2, want 1`, exit 1); `down` and the `run` trap left no container; the published
  port was reachable from the workstation; wrong allow-list, unknown context, missing context and an unlabelled
  container of the same name were each refused.
- `backend-unit`, `testdb` and the core `meta` gate green through `check.mjs` with all four pieces installed.
- Self-tests under `assets/pieces/{backend,testdb,ledger}/test/`: 11, 17 and 23 pass (2026-12-29). They use throwaway git
  repositories and fake `docker`/`supabase` executables.
- CLI flags used above were read from `supabase … --help` of CLI 2.101.

Not verified: anything against a hosted project. No function, Worker, migration or secret was deployed or set;
`fn-live-diff.sh` and `prod-migrations.sh` ran only against fakes, so the real download layout, the CSV output
of `db query`, and whether the management API accepts a multi-statement transaction are assumptions taken from
the reference project's usage. The Worker variant's handler test ran; `wrangler` was never invoked. The
"Another backend host" table and its gate entries are not from a run, nor is `wrangler secret bulk` with
an env-format file (taken from the CLI's documentation), nor anything under "Procedures with a trigger".

Run again on 2026-12-29: see the table at the end of this file's test-database section in the piece's
self-tests (`status`, `dockerHost` validation and `purge` are covered there with a fake `docker`).
