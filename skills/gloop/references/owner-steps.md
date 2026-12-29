# Owner steps: what needs the owner's hands, and in what order

Each piece brings its own owner steps into `docs/setup.md` when it is installed, with lead time, whether the
step can be undone, and a read-only verify command where one exists.

```bash
node tools/gloop/setup.mjs pending            # the open steps, in order
node tools/gloop/setup.mjs pending --verify   # the same, and runs each step's read-only verify
node tools/gloop/setup.mjs done <id>          # after the owner says it is done and the verify passed
```

The agent never does these steps. It shows them, waits, runs the verify, and marks them done. This page gives
the order across pieces, because some steps have long lead times or cannot be undone, and finding them by
failure costs days. The ids below are the ids the pieces install; a step appears in `docs/setup.md` only once
its piece is installed.

## The steps that are the real security boundaries

The guard hook, the stamps and the go log are local files that an agent can edit. They catch accidents. What
stops a wrong release when the agent is wrong, careless or misled is outside this machine or outside the
agent's hands. Do these before the first release and do not let them slide:

| Step (piece) | What it bounds | What to set |
|---|---|---|
| `branch-protection` (core) | the production branch, and with it the website | Protect the production branch so that the login the agent uses on this machine cannot move it alone: a required pull request with one approval from a person, or pushes restricted to a separate release identity; no force pushes; no bypass for administrators. A sole owner who lets the agent release with their own login has no remote boundary: say so knowingly and record it in `docs/decisions.md` |
| `consent-prompts` (core) | every deploy, upload and production push | When an agent runs `node tools/gloop/go.mjs --go …` as a command, the guard hook and the ask rule in `.claude/settings.json` make the harness ask first. The owner answering that prompt is the consent; the text after `--go` is only the record. A go line inside a script is never shown, and `go.mjs` refuses it unless the owner runs the script in a terminal. Never release from a session started with permission prompts bypassed |
| `asc-api-key` (release-ios) | what the machine can do in App Store Connect | The lowest role that can upload: Developer for internal TestFlight, App Manager only if external testing is needed, never Admin |
| `play-service-account`, `play-service-account-access` (release-android) | what the machine can do in Play | Access to this app only, release to testing tracks only, no production release permission |
| `backend-cli-login` (backend) | the hosted backend | The CLI sign-in is account-wide and usable by any process on this machine. Sign in for the deploy and out afterwards, or deploy from your own terminal, if that is more than you want to grant |
| `web-hosting-project`, `web-env` (web) | the hosting account | The agent has no login on the host: the site deploys from git. Production variables are scoped to Production only |
| `ci-branch-protection` (ci) | the integration branch | Required status check on pull requests |

**A private repository on GitHub's free plan cannot have branch protection or rulesets.** The verify command
of `branch-protection` (and the settings page) then answers "Upgrade to GitHub Pro or make this repository
public to enable this feature". Nothing has to be bought to continue. Tell the owner the three choices and
let them pick: a paid plan; a public repository; or no remote boundary, written down as a decision in
`docs/decisions.md` (then mark the step done with `setup.mjs done branch-protection --note "<the decision>"`).
With the third choice the local guard and the permission prompt are all that stands between a mistake and
the production branch, and `ci-branch-protection` cannot be set either.

Everything else on this page is about order and permanence, not about security.

## Start these on day 0 even though nothing needs them yet (long lead time)

| Step | Why now |
|---|---|
| Apple Developer Program enrolment (`ios-team-id`) | From a day to two weeks. Nothing can be uploaded, and push cannot be configured, without it. |
| Google Play developer account and identity verification (before `play-app-created`) | Days. |
| Recruit closed-test testers (`play-closed-test-clock`), personal Play accounts only | Production access needs 12 opted-in testers for 14 days in a row. The clock starts only after the first closed release, so every earlier step is on its critical path. |
| Domain (`web-domain`) | Up to a day for DNS. |

### Store-readiness timeline

Trigger: the owner names a store launch date, or says "we will be in the stores". Do it on day 0, as a dated
list in `docs/setup.md` under "Store timeline", counted back from the launch date:

1. Launch date minus about 5 weeks (personal Play account): first closed-test release is live with 12 testers
   opted in. That needs `play-app-created`, `android-upload-keystore`, `play-first-manual-aab`,
   `play-service-account` before it, so those start in week one.
2. Minus 3 weeks: first external TestFlight build submitted for beta review (`beta-review-contact`); the
   first review of a new app can take days.
3. Minus 2 weeks: store listing text, screenshots, privacy answers and `play-app-content` done by the owner
   in the consoles; the reviewer test account exists.
4. Minus 1 week: the build that will be submitted is on TestFlight and in closed testing; the remote
   minimum-version config (`app.md`, "Remote minimum version") is in place before this build is cut.
5. Launch: submission and production release are the owner's hands in the consoles.

Put each date in the list; a date that passes with its line unticked is the first thing to tell the owner at
the next session start.

## Decide before the first build that leaves the machine (cannot be undone)

| Step | What is permanent |
|---|---|
| `ios-bundle-id`, `android-package` | Fixed by the first upload. Until then the scaffold holds the placeholder `com.example.<slug without dashes>`. Change it with one command, `node <skill>/scripts/gloop.mjs set bundleId=<id> androidPackage=<id>`, which rewrites every seed file that holds the old value; then run `check.mjs --all`. The step's verify (`conf.mjs final <key>`) fails while the placeholder is in place, and a release is blocked on it. |
| `asc-app-record` | Created once on the web. Never delete an app record that has received a build: the bundle id cannot be reused. |
| `ios-first-version` | The first uploaded build fixes that version train. Start at 0.1.0 and never upload a throwaway build under the launch version. |
| `play-app-created`, `play-first-manual-aab` | The package name is fixed, and accepting Play App Signing is permanent. |
| `backend-project` | The region cannot be changed without a new project. Choose it next to the users, and put the website's function region next to it (`web-region`). |

## Day 0: needed for the local walking skeleton

Only this blocks step 7 of the skill:

1. `android-system-image`, when the product has an Android app and the machine lacks a system image.
   `bash apps/android/scripts/emu.sh image` is the read-only check: it prints the installed image or says that
   none is installed, and creates nothing. When it prints one, mark the step done.

Everything else can be pending while the skeleton is proven. `git-remote`, `commit-email`,
`branch-protection` and `consent-prompts` should follow within the first day.

## When the `testdb` piece is installed (first migration)

`testdb-docker-host`: three keys in `gloop.local.json`, never in a tracked file. The owner names the
context; the agent writes `dockerContext` and `testdbAllowEndpoints` with `gloop.mjs set --local`; the
owner writes `dockerHost` by hand (`set --local` refuses it). Shapes and how to find
each value are in `backend.md`, "Docker host". Check with `node tools/gloop/doctor.mjs --probe`.

## Before the first website release

`git-remote` → `branch-protection` → `web-hosting-project` → `web-production-branch` → `web-previews` →
`web-env` → `web-region` → `web-domain` (then `gloop.mjs set web.url=https://<domain>`).
Previews must not reach the production backend: the default is previews off.

Releasing the website without being asked each time is the owner's choice and off by default. The owner
switches it on by editing `release.webAutoRelease` to `true` in `gloop.config.json` by hand and writing
one line in `docs/decisions.md`, exactly `YYYY-MM-DD webAutoRelease: approved` (to switch it off again:
`YYYY-MM-DD webAutoRelease: revoked`; the most recent line decides; the date is the day of the ruling, never a
later one). From then on a website release that passes every mechanical check goes out without a prompt;
hotfix and rollback still ask. The installer's `set` refuses that key, and the guard refuses an Edit or Write
that changes the key or a line naming `webAutoRelease`, and the shell writes to `docs/decisions.md` that it can
read. That stops a mistake, not an agent that sets out to: the key, the ruling line and the stamp the checks
read can all be written by routes the guard does not read. So switching this on means trusting the agent with
website releases, and what still holds then is branch protection on the production branch that the agent's
login cannot bypass (`branch-protection`).

## Before the first backend deploy

`backend-project` → `backend-cli-login` → `ledger-link-dir` (with the `ledger` piece) → `backend-oldest-client`.

## Before the first TestFlight upload

`ios-team-id` → `ios-bundle-id` → `asc-api-key` → `asc-app-record` → `ios-first-version` →
`testflight-internal-group`. `beta-review-contact` is needed only before the first external build.

## Before the first Play upload

`android-package` → `play-app-created` → `android-upload-keystore` → `play-service-account` →
`play-service-account-access` → `play-first-manual-aab` → (closed testing) `play-app-content` →
`play-closed-test-clock`. `google-oauth-signing-keys` only when the app uses Google sign-in, after the first
manual AAB. The `gloop-ship` skill's `references/play.md` is the procedure; if its order differs, follow
the piece's steps as `setup.mjs pending` prints them.

## Before the first milestone run

`workflow-size` (milestones piece).

## Credentials that already exist on the machine for another app

Some are machine-level and reusable (an App Store Connect API key of the same team), some are per app and
never reused (an upload keystore), and some may sit under another app's directory (a Play service account).
The owner decides and moves files; the agent records paths in `gloop.local.json` and verifies through the
`check` lanes. The matrix is in the `gloop-ship` skill, `references/credentials.md`. Any credential with an
end date goes into the expiry register (`backend.md`, "Expiry register").
