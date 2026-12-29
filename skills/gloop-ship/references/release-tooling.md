# Release tooling: what each mechanism is for, CI, the nightly check, what was verified

Read this when a release script behaves unexpectedly, when setting up CI or the nightly check, or to see why a
mechanism exists and what has and has not been verified.

## Pieces and files

| Piece | Installs | Needs |
|---|---|---|
| `release` | `tools/gloop/release-lib.mjs`, `release-plan.mjs`, `release-check.mjs`, `release-summary.mjs`, `release-web.mjs`, `version.mjs`, `store.mjs` | `core` |
| `release-ios` (macOS) | `apps/ios/fastlane/Fastfile`, `Appfile`, `release/testflight/description.txt`, `review-notes.txt`; owner steps | `core`, `release`, `ios` |
| `release-android` | `apps/android/fastlane/Fastfile`, `Appfile`, `apps/android/app/release-signing.gradle`; owner steps | `core`, `release`, `android` |
| `ledger` | `tools/gloop/ledger.mjs`, `backend-deploy.mjs`, `prod-migrations.sh`, `fn-live-diff.sh`, `ops/rollouts/TEMPLATE.md`; owner step | `core`, `backend` |
| `ci` | `.github/workflows/gloop-ci.yml`, `tools/gloop/ci-gates.mjs` | `core`; the repo is on GitHub |
| `nightly` (macOS) | `tools/gloop/nightly.mjs` | `core` |

Install with the gloop skill: `node <gloop skill>/scripts/gloop.mjs add <piece>`. Each piece has a
self-test (`node --test <piece>/test/*.test.mjs` inside the skills repo). The release scripts take globs, gate
selection, the fix rule, argument parsing and the consent check from core's `tools/gloop/lib.mjs`; they
keep no copy. Commit trailers they read: `Feature:`, `No-Test-Reason:`, `Covers-Fix:`.

## Release scope (`release-plan.mjs`)

"Scope" is how much a release must run: it is not a gate's `level` (`fast` or `device`) in `gates.json`.

| Scope | Runs | Chosen when |
|---|---|---|
| `full` | every gate that covers the target: the always-gates, the gates its own files select and the gates shared files (backend, tools, fixtures) select, by the path rules of `gates.json`. A gate that only another target's files select is left out and named in the plan (a website release does not wait for the simulators). A counted file no rule matches selects all of these | first release of the target; no full green run within `release.fullMaxAgeDays` (7); a path in `release.fullPaths` changed (gate definitions, tooling, lock files); a version file changed in more than its version |
| `changes` | gates selected by the changed paths, plus the always-gates | the usual case |
| `direct` | always-gates only | everything since a commit with a full green record is inert: a version bump only (every changed line of the version file is, as a whole line, `versionCode = <n>`, `versionName = "x.y.z"`, `MARKETING_VERSION:`/`CURRENT_PROJECT_VERSION:` or `"version": "x.y.z"`; any other change to that file is `full`), or paths whose `gates.json` rules select no gate (docs, `ops/**`, `release/**` once `release-ios` is installed). `gates.json` is the only list of such paths |

"Since the last release" is the production branch for the website and the newest `ship/<target>/…` tag for an
app. Only files that count for the target are looked at (`release.targetPaths`: an iOS-only change does not make
the website wait). A full green record is a release tag of the same target whose note says `gates: full green`
(another target's tag covers other gates and does not count), or a stamp that
shows every gate green on a committed tree (a green night counts for every target); the stamp of the commit being released does not vouch for itself.
`--base <ref>` overrides the base and is printed in the plan; using it to make the plan smaller is weakening a
check.

## Checks (`release-check.mjs`) and the incident each one prevents

| Check | Refuses when | Incident class |
|---|---|---|
| `remote` | the repository has no release remote | "released" from a repository that lives on one machine |
| `integration` | the commit is not on the **pushed** integration branch (hotfix: not descended from the pushed production branch) | a release built from a feature branch that was never landed |
| `pushed` | the commit is in no branch of the remote | production running a commit nobody else can see |
| `not-released` | nothing new since the last release | an empty release that burns a build number |
| `clean` | any modified, staged, renamed or untracked file that selects a gate (read from `git status -z`) | "tested" tree is not the released tree; a renamed or oddly named file hiding from the check |
| `local-tree` | the checkout is not at the checked commit | built and uploaded the wrong commit |
| `stamp` | no stamp for exactly this tree covers the required gates | "all green" claimed from a run on another tree, or from memory |
| `ledger` | the repo has backend changes that are not deployed | a site or app released against a backend that was never deployed |
| `fix-tests` | a `fix` commit since the last release touches no test, gives no `No-Test-Reason:` and is not covered by a later `Covers-Fix:` commit (core's rule, the same one `commit-check.mjs` applies) | a fix that regresses because nothing pins it |
| `identifier` (apps) | the bundle id or package name is still the installer's placeholder | a first upload that makes `com.example.…` permanent |

Other mechanisms:

| Mechanism | Incident class |
|---|---|
| `release-summary.mjs` writes the go / no-go text; blockers include open owner steps (also `git-remote`, and `branch-protection` for the website), a missing production address, a missing or old credential check and a red nightly; anything it cannot read is a blocker; the text is kept in `.gloop/release/<target>.txt` | the owner said yes to a summary that an agent wrote from impressions; "no open steps" reported because the list could not be read |
| `release-web.mjs release\|hotfix\|rollback --expect <sha>` is the procedure for moving the production branch (not a lock: branch protection is): checks again, needs a go, pushes the full ref name itself. The commit is on the command line, so the go and the prompt are for it; another commit at HEAD is refused | a raw push of the wrong commit; a first release that fails because the branch does not exist yet |
| `store.mjs` runs only when `go.mjs` started exactly this command (core's `verifyGo`); only known lanes and known arguments, each key once, fastlane's arguments rebuilt from the checked map; `release-check` before upload lanes | an upload started straight from `fastlane`; a go for one lane reused for another; a second `aab:` that swaps the file after the check |
| Play: `closed` only to a track in `release.closedTracks`; `production` refused by script and lane | a "closed test" upload that was a production release |
| a build is recorded even when the lane fails after building; an upload is recorded apart (`.gloop/store-uploads.jsonl`) when an upload lane finishes or `ios confirm build:<n>` finds it in the store | a failed lane leaving nothing to go on; "uploaded" assumed because a build exists |
| iOS build number = max(the store's latest, every number recorded on this machine for the version) + 1; `external` needs one artifact per number, the checked tree and a recorded upload | a build whose upload failed sharing its number with the next artifact, and `external build:<n>` sending out whichever of the two Apple holds |
| the ledger check is always `ledger.mjs --check`; no command is read from the config | a config edit that makes the release check run something else |
| `backend-deploy.mjs` and `prod-migrations.sh apply` check their own go and deploy only committed, pushed source | a deploy typed outside the gate; production running code that is in no commit |
| build record `.gloop/store-builds.jsonl` (commit, tree, SHA-256, build number); upload and external lanes need a match with the checked tree | the gates passed on one tree and an artifact built from another was uploaded |
| versionCode guard against every track (Android) | upload rejected after a 20-minute build; a duplicate number |
| `first_upload:true` / `first_release:true` must be passed explicitly | the first upload fixed a version nobody chose; a draft reported as shipped |
| lanes fail early and name the missing file | a build that runs 15 minutes and then fails on a missing key |
| absolute `aab:` path | a relative path resolved inside `fastlane/` and the wrong or no file went up |
| track report after every Play upload | "uploaded" taken to mean "testers have it" while it sat as a draft or in review |
| signing from `key.properties` outside the repo; UNSIGNED is said aloud | a keystore or password in the repo; an unsigned AAB rejected by Play after the wait |
| `version.mjs tag` records the gate level and never moves a tag | nobody can tell later what was tested for a release |
| `nightly.mjs` | landing runs only path-selected gates, so a gate nobody's change selects can rot unseen |

## `version.mjs`

`show` prints each surface's version. `bump <x.y.z> | --minor | --patch | --build` edits the version files
(iOS `apps/ios/project.yml`, Android `apps/android/app/build.gradle.kts`, web `web/package.json`) and never
commits. `tag --target <t> --gates full|changes|direct|none [--build <n>] [--note <text>]` creates the annotated
tag `ship/<target>/<version>[-<build>]` on HEAD; `--gates full` is refused unless the stamp for that tree shows
every gate that covers the target, and `--gates changes` unless it shows every gate the release plan for that commit and target needs
(for the website, after the production branch has moved, pass `--base <previous release commit>`). A website
whose `web/package.json` has no `"version"` is tagged `ship/web/<YYYY.MM.DD>-<commit>`. A `changes`
or `full` tag is a green record for its own target only. Pushing the tag is yours to do (`git push origin refs/tags/<tag>`); it moves no branch and needs no go.

## CI (piece `ci`)

One job on `ubuntu-latest`: `node tools/gloop/ci-gates.mjs` runs every `fast` gate that needs neither macOS
nor the owner's machine (hygiene, meta-tests, Node and web unit tests, Android JVM unit tests when the Android
piece is installed), and on pull requests `commit-check.mjs` checks that a fix names its test (title and
commits). Gates listed in `ci.skip` in `gloop.config.json` are left out and named in the log; the default
list holds `testdb`, which needs the owner's container host.

- **No macOS job by default.** Hosted macOS minutes are billed at a multiple of Linux minutes on private
  repositories, and spending is the owner's ruling.
- **A self-hosted runner is the owner's ruling too**, and if one exists it never serves `pull_request` and
  never a public repository: a pull request would run its code on the owner's machine, next to the credentials.
- **CI is not the trust anchor.** Device gates run on the owner's machine. `check.mjs` stamps the exact tree;
  landing and `release-check.mjs` refuse a tree without the stamp. A green CI run never replaces it, and a red
  CI run is a real red.
- Owner step `branch-protection` (core): protect the production branch on the remote, and require the check
  `fast-gates` on the integration branch once this workflow has run.
- The workflow has read-only permissions and no secrets. Its actions are named by version tag; the file says how
  to pin them to commit SHAs if the owner wants that.

## Nightly (piece `nightly`)

`node tools/gloop/nightly.mjs run --dry-run` and `install --dry-run` show everything and change nothing.
Installing writes a LaunchAgent, which persists on the machine, so it needs a go (so does `uninstall`):

```bash
node tools/gloop/go.mjs --go "<owner's words>" --what "install the nightly check (LaunchAgent)" -- node tools/gloop/nightly.mjs install
node tools/gloop/nightly.mjs status
```

- Slot: 03:00 when no other LaunchAgent on the machine starts within two hours of it, otherwise the hour between
  00:00 and 05:00 farthest from every other agent's start; `--hour` overrides. The reason is printed.
- Run: fetch, detached worktree at the integration head under `.gloop/nightly/worktree`,
  `worktree.mjs prepare` in it (the same links and hooks every worktree gets), machine-wide lock
  `machine-nightly` (two projects' nightlies never share the simulators), `check.mjs --all`, report
  `.gloop/nightly/<date>.md` and one line in `.gloop/nightly/nightly.log`.
- A green night leaves a stamp, which `release-plan` counts as the last full green run.
- Woken after `nightly.latestHour` (7): "skipped: late". Lock held all night: "skipped: busy".
- `release-summary.mjs` reads the last line of `nightly.log`: a red or failed night is a blocker until a rerun
  is green. Look at the report; do not explain it away.
- `uninstall` (through `go.mjs`) removes exactly the files `install` recorded in its `install.json`, and
  nothing else; `uninstall --dry-run` lists them. After a gloop upgrade run `install` again (launchd runs a copy).

## Verified, and not verified

Verified on 2026-12-29 (macOS, Node 22, git, fastlane 2.242.0 and Ruby for the lane files):

- The self-tests of `release`, `release-ios`, `release-android`, `ledger`, `ci` and `nightly` pass
  (`bash test.sh` in the plugin prints the counts).
- With **real tools**: git against a local bare repository as the remote (`release-check`, `release-web.mjs`
  including the first push that creates the production branch, the rollback, `backend-deploy.mjs`,
  `prod-migrations.sh`); core's real `go.mjs` and `verify-go.mjs`; real fastlane up to each lane's first
  credential check (`fastlane lanes`, missing env file, missing key, relative `aab:`, unsigned, production
  track, bad locale); `ruby -c`; `plutil -lint` on the generated LaunchAgent.
- With **stand-ins** (a script on `PATH` that records how it was called): `fastlane` under `store.mjs`,
  `supabase` and `wrangler` under `backend-deploy.mjs` and `prod-migrations.sh`.

Not verified: nothing here was run against Apple, Google, a hosting provider or a hosted backend.

- Every `check`, `confirm`, upload and distribution lane against App Store Connect or Google Play, including the build
  number lookup, the external-tester options, the Play track report, and how a lane fails when Apple's
  processing times out.
- `supabase functions deploy … --workdir backend --use-api` and `wrangler deploy` against a real project.
- `release-signing.gradle` with Gradle (it is not part of the self-tests).
- The CI workflow on GitHub's runners; branch protection rejecting a push.
- Loading the LaunchAgent into launchd and a scheduled run.
- Rollback commands of hosting providers.

The first real run of each of these is a verification: read the output closely, and if a lane behaves
differently from this text, fix the lane or the text in the gloop skill, not in the project.

Known limits:

- The go log, the build record and the stamps are files on the owner's machine. They stop mistakes. An agent
  that set out to forge them could; nothing here claims otherwise (`permissions.md`, "What actually stops a
  wrong release").
- The build record is per machine: a build made on another Mac cannot be uploaded from this one.
- xcodebuild prints its arguments, so the build log shows the App Store Connect key id and the path of the
  `.p8` (never the key). Do not paste a build log into a public place.
- The workflow names its actions by version tag, not by commit SHA; pinning is the owner's choice (the file
  says how).
