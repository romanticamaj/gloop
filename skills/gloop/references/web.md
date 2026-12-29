# Website piece (`web`)

Read this when the product gets a website, when a website gate is red, or before a website release.
Backend, test database and ledger are in `backend.md`.

## What it installs

| Path | Kind | What it is |
|---|---|---|
| `web/package.json`, `next.config.mjs`, `app/`, `lib/site.mjs` | seed | Next.js App Router skeleton, one page, plain JavaScript |
| `web/vercel.json` | seed | `regions` (from `webRegion` in `gloop.config.json`) and `ignoreCommand` |
| `web/deploy.config.json` | seed | `sitePaths` (paths that can change the site), `previews` (`off` or `test-backend`), `stripEnv` |
| `web/scripts/write-version.mjs` | engine | writes `public/version.json` `{commit, built_at, tree, dirty, source}`; first step of `npm run build` and `npm run dev` |
| `web/scripts/deploy-rules.mjs`, `ignore-build.mjs` | engine | the ignored-build rule and the preview rule |
| `web/scripts/e2e-gate.sh` | engine | production build, serve on a free port, prove the server is that build, Playwright, stop the port's process |
| `web/test/unit/`, `web/e2e/smoke.spec.mjs`, `playwright.config.mjs` | seed + one engine test | `node --test` unit tests; Playwright is a devDependency of `web/` |
| `tools/gloop/prod-check.mjs` | engine | fail-closed production check |

Gates: `web-unit` (fast) and `web-e2e` (heavy level: a headless browser on a local build, no simulator or emulator; lock `machine-heavy-build`). Path rule: `web/**` selects both.
`e2e-gate.sh` and `look.sh` set `NEXT_TELEMETRY_DISABLED=1`, so a local build reports nothing to the framework's
vendor. A build on the host is the host's: set the same variable in its build environment if the owner wants that.
When another folder feeds the site (for example `shared/`), add it to `sitePaths` and add a path rule for it in `gates.json`.

After install: `(cd web && npm install)`, `(cd web && npx playwright install chromium)`, then
`node tools/gloop/check.mjs --gate web-unit web-e2e`. Done means both are green and `git status` is clean afterwards.

## How the pieces of the identity fit

1. The build writes `version.json`. `commit` comes from the host's commit variable, else `git rev-parse HEAD`.
   `tree` is the same hash `check.mjs` stamps, so a live site can be matched to a stamp. `source` says where
   the identity comes from: `"git"` when the build ran in a git checkout (then `tree` and `dirty` are real),
   `"env"` when it had no checkout and only the build environment named the commit (`tree` and `dirty` are
   `null`), `"unknown"` when it had neither (`commit` is `"unknown"`).
2. The host deploys when the production branch moves. It skips the build when no path in `sitePaths` changed.
3. `node tools/gloop/prod-check.mjs [<url>] [--wait <s>]` (the address defaults to `web.url` in
   `gloop.config.json`) reads the live `version.json` and compares it with
   `git ls-remote origin refs/heads/<production branch>`. The commit must be equal, or the head ahead of the
   live commit only in paths outside `sitePaths` (the build the host skipped). Then one of three outcomes:
   - **`source: "git"`, verified in full** (exit 0, line `ok`, last line `prod-check: verified`): `dirty` is
     exactly `false`, `tree` is a 40-character hash, and `tree` is the tree of the live commit in this
     checkout.
   - **Verified by commit only** (exit 0, a line that starts `OK (commit only):`, last line
     `prod-check: verified (commit only: …)`). Two cases: `source: "env"` (`… the build had no git checkout,
     so the tree was not verified`: the commit is the build environment's word, and nothing says which files
     were built), and a clean `source: "git"` build whose commit is not in this checkout (`… tree not
     compared: commit <id> is not in this checkout`: run `git fetch` and check again for the full result).
     Say "commit only" when you report it. `--require-tree` turns both into exit 1, for an owner who wants
     the strict rule.
   - **Not verified** (exit 1): everything else. No `source` (a build made before the field existed: deploy
     again), `dirty: true`, `commit: "unknown"`, a `git` build without `dirty: false` and its tree, an `env`
     build that carries a tree, an unreachable remote, a missing file. Every request stays on the site's
     own origin: a smoke path that names another host, or a redirect to one, is also exit 1. Values from the
     live site are printed cut to 60 plain characters; `built_at` only when it is an ISO-8601 time.
4. Then it runs the read-only smoke list `web.smoke` in `gloop.config.json` (GET only): `path`, `status`,
   `contains`, `header: {name, contains}`. Add the region header there once the region is known, for example
   `{"path": "/api/ping", "header": {"name": "x-vercel-id", "contains": "<region id>"}}`.

## Release order and consent

1. Features land on the integration branch through the feature loop. Nothing deploys.
2. Release (gloop-ship): the tree has a stamp covering `web-unit` and `web-e2e`, and
   `node tools/gloop/ledger.mjs --check` exits 0 when the ledger piece is installed. A website that needs an
   undeployed migration or function must not go out.
3. Consent point: moving the production branch. The release script of the `release` piece is the way to do
   it (`tools/gloop/release-web.mjs`, driven by the `gloop-ship` skill, with the owner's go and the
   permission prompt). There is no other documented way: never push to the production branch by hand. The
   guard refuses the pushes it can read; branch protection on the remote is what refuses the rest.
4. `node tools/gloop/prod-check.mjs --wait 300`. Red: report it and ask. Do not roll back unasked.
5. Rollback (consent again): promote the previous deployment on the host, or move the production branch back.

Host CLI deploys (`vercel deploy`, `vercel --prod`, `vercel promote`, `vercel rollback`, `vercel env add|rm`,
`vercel link`) are fallbacks for when the git integration is down. They are guarded. Run them from a clean
worktree of the commit, because the CLI uploads the working directory and `vercel link` appends to `.env.local`.

## Owner steps (recorded in `docs/setup.md` by the installer)

Hosting project with Root Directory `web`; production branch set to the production branch (the host's default
is the repository default branch, which is the integration branch); region; previews decision; environment
variables scoped to Production; domain and DNS.

Previews must not talk to the production backend. Two supported states:

- `previews: "off"` (default). `ignore-build.mjs` skips every preview build, and `next.config.mjs` refuses to
  build one if the host builds it anyway.
- `previews: "test-backend"`. The owner sets `BACKEND_ENV=test` and the test backend's URL and keys in the
  Preview environment only. A preview build without `BACKEND_ENV=test` fails. This marker is a statement by the
  owner; the script cannot see whether the URL next to it really is a test backend.

## Recorded incident classes and what enforces them

| Incident class | Enforced by |
|---|---|
| A build mode skipped the fingerprint, so "did it deploy" could not be answered | `web/test/unit/build-identity.test.mjs`; `e2e-gate.sh` fails when the build wrote no `version.json` |
| Post-deploy check passed without verifying anything | `tools/gloop/prod-check.mjs` (fail closed; self-test covers each unverifiable case) |
| Functions ran in a region far from the database | `build-identity.test.mjs` (exactly one region set); region header assertion in `web.smoke` once the owner adds it |
| E2E against the dev server gave false results | `e2e-gate.sh` always builds; `playwright.config.mjs` has no `webServer` and refuses to run without `BASE_URL` |
| A leftover server on the port served an old build | `e2e-gate.sh`: free port from the OS, listener pid must be the server it started, build asset must be 200, served `version.json` must equal the file just written; exit trap kills the port's listener |
| Shell variables overrode the project's env files | `e2e-gate.sh` unsets the names in `stripEnv` |
| Two heavy gates at once on one machine | gate lock `machine-heavy-build` (core `with-locks.sh`) |
| A monorepo push triggered production builds for unrelated changes | `web/scripts/ignore-build.mjs` + `sitePaths` |
| A site release depended on a backend that was never deployed | ledger check in the release procedure (`ledger.mjs --check`); unenforced until the ledger piece is installed |
| Previews wrote to production data | `deploy-rules.mjs` (`previews`), checked at build time |
| Ops script triggered with a mistyped flag | every script here exits 2 on unknown arguments (self-tests) |
| Host refused a deploy because of the commit author e-mail | core owner step `commit-email`; unenforced here |
| Desktop-only performance check missed a slow mobile page | unenforced: performance budgets stay instructions (add when the site has real pages) |
| Image optimisation quota on the host ran out | unenforced: serve pre-sized images from object storage when the site gets many images |
| CLI fallback uploaded a dirty working directory | unenforced: text above; the commands are guarded |

## Day 0, and the first deploy

Day 0 proves the site locally: `web-unit` (level `fast`), and `web-e2e` (level `heavy`: a production build on
this machine and a headless browser; no simulator or emulator, so it is not a `device` gate). A feature's
build check runs both (`check.mjs --changed --base <integration> --level heavy`), and that is all a
website-only change needs to land: its diff selects no `device` gate. Hosted CI runs `fast` gates only, so `web-e2e`
is vouched for by the local stamp unless the CI workflow is extended to install a browser.

1. `(cd web && npm install)`, then commit `web/package-lock.json`. Worktrees, CI and the nightly run
   `npm ci --prefix web` from it (`worktree.afterNew` in `gloop.config.json` does this for every new
   feature worktree; without `node_modules` the web gates are red with that fix in the message).
2. `(cd web && npx playwright install chromium)` once per machine.
3. The end-to-end gate needs at least one commit: `version.json` records `HEAD`, and the gate refuses a build
   whose commit is `unknown`.

The **first-deploy skeleton** is the done-criterion of the first website release, not of day 0: the home page
is live on the production address, `/version.json` there names the released commit, and
`node tools/gloop/prod-check.mjs` exits 0. Until then say "proven locally; not deployed". On the first real
deploy, record in `docs/decisions.md` which of the two modes the host produced (`source: "git"`, verified in
full, or `source: "env"`, verified by commit only) and whether the owner wants `--require-tree`.

## Looking at the site

```bash
bash web/scripts/look.sh .gloop/shots / /pricing              # home-1280x800.png, pricing-1280x800.png
LOOK_VIEWPORT=390,844 bash web/scripts/look.sh .gloop/shots /  # home-390x844.png
```

It builds, serves on a free port, takes full-page screenshots with the project's Playwright and stops the
server. The viewport is part of each file name, so two widths of one page are two files. Never the dev server. It asserts nothing; it is for looking and for evidence in a feature's run record.

## Take it off this machine

`rm -rf web/.next web/test-results web/node_modules`. The Playwright browsers are shared with other projects
and stay.

## Procedures with a trigger (no script)

- **Observability.** Trigger: before the first production deploy. Owner step (the host's log retention, and
  an error service if the owner wants one). Server errors must carry the commit from `version.json`; add one
  smoke entry per route that must never be down. Not run here.
- **Usage watchers.** Trigger: the first free-tier limit that would take the site down or cost money (build
  minutes, image optimisation, bandwidth, function invocations). The owner turns on the host's spend limit
  and usage e-mail; record the limit and where the alert goes in `docs/setup.md`. The agent has no login on
  the host and reads no usage page.
- **Performance budget.** Trigger: the site has real pages. Measure a phone profile, not only desktop.

## Another host

`write-version.mjs`, `prod-check.mjs`, `e2e-gate.sh` and the unit tests do not depend on the host. What changes:

| Concern | Vercel (default) | Cloudflare Workers/Pages | Fly.io |
|---|---|---|---|
| Deploy trigger | production branch moves | same (git integration), or `npx wrangler deploy` through `go.mjs` | `fly deploy --build-arg COMMIT_SHA=<sha>` through `go.mjs`; there is no git trigger |
| Commit for `version.json` | `VERCEL_GIT_COMMIT_SHA` | `CF_PAGES_COMMIT_SHA` / `WORKERS_CI_COMMIT_SHA` | pass `COMMIT_SHA` into the build (the image has no `.git`) |
| What `prod-check` can verify | depends on whether the build machine has `.git`: with it `source: "git"` (in full), without it `source: "env"` (commit only). Not known until the first deploy | same | `source: "env"`: commit only. `--require-tree` fails here until the build runs in a checkout |
| Region pin | `web/vercel.json` `regions` | not applicable (runs at the edge); delete `vercel.json` and the region assertion in `build-identity.test.mjs` | `primary_region` in `fly.toml`; assert `fly-region` in `web.smoke` |
| Skip unrelated builds | `ignoreCommand` | build watch paths in the project settings (owner step); `ignore-build.mjs` is unused | not needed: nothing deploys by itself |
| Preview rule | `VERCEL_ENV=preview` | `CF_PAGES_BRANCH` differs from the production branch (set `PRODUCTION_BRANCH` in the build environment) | no previews unless you create apps for them |
| Rollback | promote previous deployment | `npx wrangler rollback` | `fly deploy --image <previous image>` |
| Guarded commands | already listed | already listed | add `Bash(fly deploy *)` and `Bash(flyctl deploy *)` to `permissions.ask` in `.claude/settings.json` and to `tools/gloop/guarded.json` |

The gate entries stay exactly as the piece installed them (`web-unit`, `web-e2e`): they do not name the host.
For a site that is not Next.js at all, do not install `web`; write these two entries and one path rule into
`gates.json` yourself, keep the names, and keep the rule that the end-to-end gate runs a production build:

```json
"web-unit": { "cmd": "npm --prefix web test", "level": "fast", "stallSec": 300, "maxSec": 900 },
"web-e2e":  { "cmd": "bash web/scripts/e2e-gate.sh", "level": "heavy", "locks": ["machine-heavy-build"], "stallSec": 600, "maxSec": 1800 }
```
```json
{ "match": "web/**", "gates": ["web-unit", "web-e2e"] }
```

Copy `write-version.mjs`, `e2e-gate.sh` and `tools/gloop/prod-check.mjs` from the piece as project files:
the release procedure needs `/version.json` whatever the framework. None of this was run for another host or
framework.

`vercel.json` and `build-identity.test.mjs`'s region assertion are the only Vercel-shaped files. The test is an
engine file: on another host, change it in the gloop skill (or accept the edited-engine report from `upgrade`).

## What was verified

Verified on 2026-12-28, macOS, Node 22.22, Next.js 16.5.3 (Turbopack), Playwright 1.66.1, in a sample project
installed with the real installer:

- `web-unit` and `web-e2e` green through `check.mjs`; the e2e gate took 5 to 7 seconds on the skeleton; no file
  left behind and no listener left on the port.
- `prod-check.mjs` against local servers: matching commit passes; non-matching commit exits 1; against the
  sample's own `next start` it read the `version.json` the build wrote.
- Self-tests (`assets/pieces/web/test/`): 29 pass on 2026-12-29, among them the three outcomes above against
  local servers and a local bare remote: a `git` build in full, an `env` build (written by `write-version.mjs`
  outside a checkout with `COMMIT_SHA`) by commit only, `--require-tree`, every refused mix, and that no
  request leaves the site's origin.

Not verified: any real host. No hosting project was created and nothing was deployed, so `ignoreCommand`,
`regions`, the commit variables on a build machine, whether `.git` is available there (which decides between
`source: "git"` and `source: "env"`, and whether a host adds files that make a `git` build `dirty`), the
preview environment detection on Cloudflare, and every row of the Fly.io column are from documentation and
the reference project, not from a run. The leftover-server refusal branch of `e2e-gate.sh` was not triggered in a run.
