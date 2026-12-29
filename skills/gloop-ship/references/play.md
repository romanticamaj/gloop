# Google Play uploads

Read this for any Play upload: the first one and later ones, internal or closed testing.

`<go>` stands for `node tools/gloop/go.mjs --go "<the owner's words>" --what "<plain description>" --`.
Every lane runs as `<go> node tools/gloop/store.mjs android <lane> [key:value…]`, `--go` first: the
permission prompt is the owner's consent, also for the read-only lanes. `store.mjs` runs only when `go.mjs`
started exactly that command, accepts only the lanes and arguments in its table (a key given twice, such as a
second `aab:`, is refused), and before an upload lane it runs `release-check --target android` and stops when
it is red. The `build` lane runs from a committed tree and records commit, tree and the SHA-256 of
the AAB; `internal` and `closed` send only an AAB that is in that record with the tree that was just checked.
An AAB built by hand, built before the last commit, or changed after the build is refused: build again.

## First upload

1. **Tooling.** Pieces `release` and `release-android` installed (the gloop skill), and the last line of
   `apps/android/app/build.gradle.kts` is `apply(from = "release-signing.gradle")`.
2. **Owner steps.** `node tools/gloop/setup.mjs pending`. In this order:

   | Step id | What the owner does | Lead time | Permanent? |
   |---|---|---|---|
   | `android-package` | decides the package name (`gloop.mjs set androidPackage=…`; the installer's `com.example.…` placeholder blocks the release) | minutes | yes, after the first upload |
   | `play-app-created` | creates the app in the Play Console | minutes; a new account needs identity verification, days | package name: yes |
   | `android-upload-keystore` | creates a **new** upload keystore and `key.properties` outside the repo, in their own terminal | 10 minutes | a lost key needs a reset by Google, days |
   | `play-service-account` | decides where the service account file lives (shared machine-level, or a per-app copy) and puts it there | minutes | no |
   | `play-service-account-access` | grants that account access to this app, testing tracks only | minutes to a day | no |
   | `play-first-manual-aab` | uploads the first AAB by hand in the console and accepts Play App Signing | 15 minutes | yes |
   | `play-closed-test-clock` | personal accounts: starts the closed test with 12 testers; it must run 14 days in a row before production access can be requested | 14 days plus review | restarts if testers drop below 12 |
   | `play-app-content` | before the first closed test: listing minimum, content rating, target audience, Data safety | an hour plus review | no |
   | `google-oauth-signing-keys` | when Google sign-in is used: OAuth clients for the upload key **and** the Play App Signing key | 20 minutes | no |

   You never create, copy, move or open a keystore, a `key.properties` or a service account file, and you never
   see a keystore password. You record paths in `gloop.local.json` (`credentials.md`). When the closed-test
   clock starts, write the start date and the earliest production-request date into `docs/setup.md` notes.
3. **Tree and gates.** Integration head, pushed, clean (`git fetch origin && git merge --ff-only origin/<integration>`).
   `release-plan --target android`, the `check.mjs` command it prints (first release: `full`), then
   `release-check --target android` exits 0.
4. **Build for the owner's manual upload** (needed once, for `play-first-manual-aab`):
   ```bash
   <go> node tools/gloop/store.mjs android build
   ```
   The lane prints the absolute path of the AAB and whether it is signed. "UNSIGNED" means `key.properties` is
   absent: stop, the keystore step is open. Give the owner the path; they upload it in the console.
5. **Credential check (read-only consent point).** `<go> node tools/gloop/store.mjs android check`, with
   what the owner said in this session as the go text; they also answer the permission prompt. It reads only: the service account is valid and
   can see the package. A failure lists the owner steps that usually cause it.
6. **Summary.** `node tools/gloop/release-summary.mjs --target android`. Exit 1: report blockers, stop.
7. **Consent point: the upload.** Ask with the summary shown, naming the track and that this first API upload
   will be a draft.
8. **Upload.** The versionCode must be greater than every code on every track; the manual AAB used one, so
   first `node tools/gloop/version.mjs bump --build`, commit, run the gates the plan asks for (`direct`),
   build again, then:
   ```bash
   <go> node tools/gloop/store.mjs android internal aab:<ABSOLUTE path> first_release:true changelog:"<notes>"
   ```
   `first_release:true` uploads as a **draft** (the API refuses anything else while the app has never been
   rolled out) and prints the console steps for the owner. Use `closed` instead of `internal` for a closed
   track: it uploads to `alpha` unless `track:<name>` names another track listed in `release.closedTracks` in
   `gloop.config.json`.
9. **Verify.** The lane ends with the track report. Read it literally:

   | Report says | Meaning |
   |---|---|
   | `status=draft` → NOT SHIPPED | nobody can install it; the owner finishes the release in the console |
   | `status=completed` → NOT CONFIRMED | sent; it may be in review or held by managed publishing. It counts as shipped only when the Play Console shows it available to testers |

   Report "uploaded, not yet shipped" until the owner confirms the console state. Then
   `<go> node tools/gloop/store.mjs android status` and record it.
10. **Record.** `node tools/gloop/version.mjs tag --target android --gates <full|changes|direct>`, push the tag.

## Later uploads

`version.mjs bump --build` and commit → gates (`release-plan --target android`) → `build` → `check` if the last
check is older than a week → summary → **go** → `internal` or `closed` **without** `first_release:true`
(release status `completed`) → read the track report → tag. Never keep using `first_release:true` to get past
an error: a draft reaches nobody.

## Rules

- `aab:` is always an absolute path. The lanes run inside `apps/android`.
- Do not upload a test build while a production release is in review: Google cancels that review and starts
  the whole batch again. Ask the owner first.
- There is no production lane, and `track:production` is refused by `store.mjs` and by the lane, whatever
  `release.closedTracks` says. Both are seat belts. The real limit is the service account: the owner grants it
  testing tracks only, so nothing on this machine can publish to production. A production release is created
  by the owner in the console.
- If a build lane fails after it produced the bundle, `store.mjs` still records the build. If an upload lane
  fails, run `status` before anything else; never upload again on a guess (the versionCode may be used up).
- Google sign-in that works in debug and fails from the store build means the OAuth client for the Play App
  Signing key is missing (`google-oauth-signing-keys`).

## What cannot be undone

A versionCode that reached Play is used up, even as a draft. A published release cannot be recalled: the owner
halts the rollout in the console and the fix goes out with a higher versionCode. The package name is permanent.

## When it stops before it is done

The owner asked and it did not finish (no go, an open owner step, a red check): if `tools/gloop/features.mjs`
exists, run `node tools/gloop/features.mjs request add --kind release-android --words "<the owner's words>" --stopped "<why>"`,
commit `features/requests.jsonl`, and `request close <n> --outcome done` once it has gone out and is verified.
