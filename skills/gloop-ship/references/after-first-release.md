# After the first release: procedures with a trigger

Read this when the first release of a surface is out, when a credential or certificate nears its end date, or
when an old app version must stop working. None of these has a script: each is a short procedure, a place where
its state is written down, and the event that starts it. They are here so they are not forgotten, and so nobody
believes a tool is doing them.

## The "first deploy" is the done-criterion of the first release

Trigger: the first website release or backend deploy of the project.
Day 0 ends with a skeleton that runs on this machine only. The path to production is proven when, once:
one page is live and `prod-check.mjs` passed against its version endpoint; with a backend, one migration was
applied with `prod-migrations.sh apply`, one function deployed with `backend-deploy.mjs`, and
`ledger.mjs --check` is clean afterwards. Record the date in `docs/decisions.md` ("first deploy proven"). Until
then say "not yet released", not "set up".

## Minimum supported version and forced update

Trigger: before the first store build goes to anyone outside the team; again before any backend change that an
old app version cannot survive.
1. The backend serves a small public config (a function or a static file): `minVersion` per platform, and an
   optional message. The app reads it at start and, when its own version is lower, shows a blocking "update"
   screen with the store link. This is a feature: build it with `gloop-feature`, with a test on each platform.
2. The rollout file of a breaking backend change has the line "Oldest app version still in use" (the template
   asks for it). Raise `minVersion` only after the fixed build is available in the store to everyone, and only
   with a go: it locks people out.
3. Until the app has this, every backend change must keep every released version working (expand, then
   contract), and the rollout file says so.

## Crash and error reporting

Trigger: the first build that reaches a tester who is not sitting next to the owner.
Choosing a service is a ruling (a third party receives user data; it changes the privacy labels and the Data
safety form). Record it in `docs/decisions.md`, add the SDK as a feature, and note where to look in
`docs/setup.md`. Until then the release report says: "no crash reporting; problems arrive by word of mouth".
For the backend, the function logs of the host are the record; write the command that reads them into
`docs/setup.md`.

## Expiry register

Trigger: any owner step that creates something with an end date; the start of every release procedure (read it).
Keep a table in `docs/setup.md`, dates only, never values:

| What | Ends | Lead time to renew | Who |
|---|---|---|---|
| Apple Developer Program membership | yearly | days if payment fails | owner |
| Distribution certificate / provisioning (automatic signing renews; check after a year) | yearly | minutes | owner |
| APNs auth key (does not expire) or APNs certificate (yearly) | per kind | minutes | owner |
| Play closed-test clock (12 testers, 14 days) | start date + 14 days | restarts when testers drop | owner |
| Domain registration and TLS (when not managed by the host) | per registrar | days | owner |
| Third-party API keys and tokens with an end date | per service | per service | owner |
| TestFlight builds | 90 days after upload | upload a new build | agent, with a go |

An entry within 30 days of its date is a blocker you raise beside the summary (`--blocker`).

## Usage and cost watchers

Trigger: the first paid service, or the first service with a free-tier limit that would stop the product.
The owner sets a budget alert in the service's own console (owner step; record the threshold in
`docs/setup.md`). You do not poll billing pages. A paid call you run yourself always states its expected cost
first and needs its own go.

## Store-readiness timeline

Trigger: the owner names a date by which the app should be public. Work backwards; these waits cannot be shortened.

| Step | Typical wait |
|---|---|
| Apple Developer Program enrolment | a day to two weeks |
| Play developer account identity verification | days |
| Play personal account: closed test with 12 testers | 14 days in a row, then about a week of review |
| First external TestFlight build of a version (Beta App Review) | about a day |
| Play first closed release review | up to a few days |
| App Store review of the first submission | a day to a week; a rejection restarts it |
| Privacy policy page live at a public address (both stores ask for it) | as long as the website release takes |

Write the dates into `docs/setup.md` next to the owner steps, and tell the owner when a date they named no
longer fits.
