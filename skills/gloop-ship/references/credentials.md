# Store and service credentials: what can be reused for a new app

Read this when a new app must reuse this Mac's credentials, when a `check` lane fails, or when a credential
sits under another app's directory.

## Rules

- You never open, print, copy, move or create a credential file: no `.p8`, no env file, no service account
  JSON, no keystore, no `key.properties`. Not with `cat`, not with an editor, not "just to check the format".
- The owner creates and moves credentials. You tell them the conventional location and record the **path** or
  the **name** in `gloop.local.json` (untracked). Nothing from this table is ever committed.
- You verify a credential by its effect: file exists (`test -f`), `node tools/gloop/doctor.mjs`, and the
  read-only `check` lanes run through `go.mjs`. Variable **names** in an env file may be listed with
  `grep -oE '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=' <file>`, which prints only what stands
  before the `=` and nothing from a line without one. Never run it, or anything else, on a `.p8`, a `.json`, a
  keystore or `key.properties`: those have no names to list, only the secret.
- The iOS build log shows the App Store Connect key id, the issuer id and the path of the `.p8` (the build
  passes them to xcodebuild, which prints its arguments). It never shows the key. Do not paste a build log into
  an issue, a chat or any public place.
- Each credential can do only what its role allows, and that is the real limit on a lane: ask for the App
  Manager role on the App Store Connect key (not Admin), and testing tracks only for the Play service account.
- Machine-level means one file serves every app of that account. Per-app means a new app needs its own.

## Matrix

| Credential | Level | Reusable for a new app? | Conventional location | Created / moved by | How you verify without reading it | Recorded where |
|---|---|---|---|---|---|---|
| App Store Connect API key (`AuthKey_<id>.p8`) | machine (one Apple team) | yes, for every app of the same team; another team needs another key | `~/.appstoreconnect/private_keys/` | owner (downloadable once) | `test -f`; `store.mjs ios check` | `ascKeyId` in `gloop.local.json` only when several keys exist; `ascDir` when the directory is elsewhere |
| Key id and issuer id | machine | yes, same team | `~/.appstoreconnect/issuer.env` (names `ASC_KEY_ID`, `ASC_ISSUER_ID`) | owner | the names-only `grep` above; `store.mjs ios check` | read by the lane; nothing recorded |
| Apple team id | machine (per team) | yes | not a secret, but private: `gloop.local.json` | owner tells you | `store.mjs ios check`; the archive signs | `appleTeamId` in `gloop.local.json`. That is its only home: not `project.yml`, not an environment variable |
| Beta review contact (name, phone, email) | machine | yes | `~/.appstoreconnect/beta-review.env` (names `BETA_CONTACT_FIRST`, `BETA_CONTACT_LAST`, `BETA_CONTACT_PHONE`, `BETA_CONTACT_EMAIL`, `BETA_FEEDBACK_EMAIL`) | owner | the external lanes fail early naming a missing name; do not list this file (it holds personal data) | nothing recorded |
| App record, bundle id, TestFlight groups | per app | no | App Store Connect (web) | owner | `store.mjs ios check` | `bundleId` in `gloop.config.json`; `testflightExternalGroup` in local |
| Play service account JSON | machine (one Play developer account) | the file yes; **access is granted per app** in the Play Console | a shared directory the owner names, for example `~/.playstore/service-account.json`, or `~/.<app-slug>/android/play-service-account.json` (per-app copy) | owner | `test -f`; `store.mjs android check` | `playServiceAccount` (absolute path) in `gloop.local.json` |
| Android upload keystore and `key.properties` | per app | **no. A new app gets a new keystore** | `~/.<app-slug>/android/` | owner, in their own terminal; you never see the passwords | `test -f` on `key.properties`; the `build` lane says signed or UNSIGNED | `androidKeyProperties` only when not at the conventional path |
| Play App Signing key | per app, held by Google | no | Play Console | Google, when the owner accepts it | owner reads the fingerprint in the console | nothing |
| Firebase / Google services config (`GoogleService-Info.plist`, `google-services.json`) | per app (one per bundle id / package) | no; the Firebase **project** can be shared, each app is registered in it | in the app directory, untracked unless the owner decides otherwise | owner downloads | build succeeds; `test -f` | path in `gloop.local.json` if outside the repo |
| OAuth clients for Google sign-in | per app and per signing key | no | Google Cloud console | owner | sign-in works from a store-signed build | client ids are configuration, not secrets |
| Push: APNs auth key (`.p8`) | machine (one Apple team) | yes, same team; the topic is the bundle id | uploaded by the owner to the push provider or the backend's secret store; a local copy under `~/.appstoreconnect/` | owner | secret **name** listed by the backend CLI; a test push to the owner's own device, with a go | secret name in the function's `secrets.json` |
| Push: FCM service account / server credential | per Firebase project | yes for apps in the same Firebase project | backend secret store | owner | secret name listed | secret name |
| Hosting CLI login (Vercel, Cloudflare, Fly) | machine, per account | yes | the CLI's own store | owner runs the login | the CLI's `whoami`; `doctor.mjs` | account or team name only when the CLI needs it |
| Hosting project link | per app | no | set in the host's dashboard; never `link` inside the repo unless the web piece says so | owner | `prod-check.mjs` after a release | project name in `gloop.config.json` |
| Backend CLI login (Supabase and similar) | machine, per account | yes | the CLI's own store | owner | `prod-migrations.sh list` (read-only) | nothing |
| Backend project ref and link directory | per app | no | link directory **outside** the repo | owner creates the link | `prod-migrations.sh list`, `fn-live-diff.sh --list` | `supabaseProjectRef`, `supabaseLinkDir` in `gloop.local.json` |
| Backend secrets (API keys of third parties, cron keys) | per app | a third-party key may be shared if the owner decides; record the decision | the backend's secret store, never the repo | owner sets the value | the **name** appears in the secrets list | name in `secrets.json` and in the ledger (`secret:<NAME>`) |

## The App Store Connect key on a Mac that already ships another app

Usual finding: `~/.appstoreconnect/` exists, with `issuer.env`, `beta-review.env` and one or more keys in
`private_keys/`. For a new app of the same team, nothing is created.

1. Ask the owner how many keys are there, or have them run `ls ~/.appstoreconnect/private_keys` (file names
   only). The project's settings deny you reading under `~/.appstoreconnect/`; that is intended.
2. One key: nothing to record. Several keys: ask the owner which key id belongs to the team of the new app and
   record `ascKeyId` in `gloop.local.json`. Do not guess from file dates, and do not try each key.
3. The owner creates the app record (bundle id) in the web console; the key cannot.
4. `go.mjs … -- node tools/gloop/store.mjs ios check` proves the key sees the app.

## A shared file sits under another app's directory

Typical case: the Play service account JSON lives at `~/.<other-app>/…` because that app came first, and the
new app's lanes need the same account.

You do not copy or move it, and you do not point the new app at it on your own. Put the choice to the owner:

| Option | What it means | When it fits |
|---|---|---|
| Shared machine-level location (the owner names it, for example `~/.playstore/service-account.json`) | the owner moves the file once and updates the other app's path; one file to rotate | the same developer account serves both apps for the long run |
| Per-app copy (`~/.<app-slug>/android/play-service-account.json`) | the owner copies it; two files to rotate | the apps may later move to different accounts or people |
| Point at the other app's path | no file changes; the new app breaks if the other app's directory is tidied away | a short trial only; say so |

Whatever they choose, your part is one line in `gloop.local.json` (`"playServiceAccount": "<absolute path>"`)
and the read-only check. Then remind them of the step people forget: the account needs access to the **new
app** in the Play Console (Users and permissions), testing tracks only.

The same reasoning applies to any shared file found under another app's directory. The keystore is the
exception: it is never shared; the new app gets a new one.

## When a check lane fails

| Message | Cause | Who acts |
|---|---|---|
| `ASC_KEY_ID and ASC_ISSUER_ID not set. Expected in …/issuer.env` | file missing or names differ | owner creates the file; you verify names |
| `…AuthKey_<id>.p8 is missing` | key id does not match a file | owner; or record the right `ascKeyId` |
| app not visible to the key | no app record for the bundle id, or the key is of another team | owner (`asc-app-record`) |
| `Play service account file is missing` | path not recorded or wrong | record the path the owner gives |
| Play: package not found / permission denied | no first manual AAB yet, or the account has no access to this app | owner (`play-first-manual-aab`, `play-service-account-access`) |
| `UNSIGNED` from the build lane | `key.properties` absent at the expected path | owner (`android-upload-keystore`) |
