# TestFlight uploads

Read this for any TestFlight upload: the first one, later ones, internal or external testers.

All store commands have one shape. `<go>` below stands for
`node tools/gloop/go.mjs --go "<the owner's words>" --what "<plain description>" --`.

```bash
<go> node tools/gloop/store.mjs ios <lane> [key:value…]
```

`--go` comes first, so the permission prompt appears: that prompt is the owner's consent, for every lane,
also the read-only ones. `store.mjs` runs only when `go.mjs` started exactly that command, accepts only the
lanes and arguments in its table (a key given twice or a key the lane does not take is refused, and fastlane
gets the checked arguments, never the raw words), and before any lane that uploads or distributes it runs
`release-check --target ios` and stops when that is red. It also keeps a build record
(commit, tree, SHA-256 of the artifact, build number): a lane that sends an existing file or an existing build
number runs only when that file or number was built from the tree that was just checked. So an upload without
a stamp for this tree, or of a build from another tree, is refused, whatever was said.

## First upload

1. **Tooling.** `apps/ios/fastlane/Fastfile` and `tools/gloop/store.mjs` exist. If not, install pieces
   `release` and `release-ios` with the gloop skill. That writes the lanes and adds the owner steps to
   `docs/setup.md`. It contacts nobody.
2. **Owner steps.** `node tools/gloop/setup.mjs pending`. For a first internal build these must be done:

   | Step id | What the owner does | Lead time | Permanent? |
   |---|---|---|---|
   | `ios-bundle-id`, `ios-team-id` | decides the bundle id (`gloop.mjs set bundleId=…`; the installer's `com.example.…` placeholder blocks the release) and puts the team id into `gloop.local.json` as `appleTeamId`, its only home | minutes | bundle id: yes, after the first upload |
   | `asc-api-key` | has an App Store Connect API key of that team on this Mac, App Manager role (see `credentials.md`) | none if it exists | no |
   | `asc-app-record` | creates the app record in the web console; the API cannot | 15 minutes | yes: never delete a record that has had a build |
   | `ios-first-version` | confirms the first version (template: 0.1.0) | minutes | yes: the first build fixes the version train |
   | `testflight-internal-group` | creates an internal tester group | minutes | no |

   If any is open: the upload does not happen in this run. Do steps 3, 4 and 6 anyway (they need nothing from
   the owner; the summary lists the open steps as blockers), skip step 5 while `asc-api-key` or `asc-app-record`
   is open (the check could only fail), then tell the owner exactly which steps are open, with lead time and
   what is permanent. When the owner says a step is done, run its `verify` command (file names and variable
   names only, never contents) and then `node tools/gloop/setup.mjs done <id>`.
3. **Tree.** Integration branch head, pushed, clean:
   `git switch <integration> && git fetch origin && git merge --ff-only origin/<integration>`, then
   `git status --short` is empty and `git rev-parse HEAD origin/<integration>` prints one commit twice.
4. **Gates.** `node tools/gloop/release-plan.mjs --target ios`, then the `check.mjs` command it prints, then
   `node tools/gloop/release-check.mjs --target ios` (exit 0). A first release has scope `full`: every gate that covers the iOS app (the always-gates, its own unit and simulator gates, and the gates shared files such as the backend select), not the website's or Android's.
   Green writes the stamp. Look at what the gates run (`gates.json`): a gate whose command tests nothing is
   not a green gate. Do not change it; report it as a blocker beside the summary.
5. **Credential check (read-only consent point).**
   ```bash
   <go> node tools/gloop/store.mjs ios check
   ```
   The go text is what the owner said in this session, quoted word for word; if nobody asked for a release in
   this session, ask first. The owner also answers the permission prompt. The lane only reads: the key works and can see the bundle id. A failure names the missing file or
   says the app record is not visible; that is an owner step, not something to fix around.
6. **Summary.** `node tools/gloop/release-summary.mjs --target ios`. Show it unchanged (below it, a short version in the owner's language when that is not English). Exit 1 means no go:
   report the blockers and stop. Do not ask for a go on a no-go summary.
7. **Consent point: the upload.** Ask, with the summary in front of the owner: "Upload <version> to TestFlight
   for internal testers? This is the first upload: <version> becomes the permanent start of the version train."
   Include the tester note you will pass as `changelog:` (you draft it, the owner sees it before the go; it
   needs no file). The go must come after the summary, in this session, from the owner.
8. **Upload.**
   ```bash
   <go> node tools/gloop/store.mjs ios beta first_upload:true changelog:"<what testers should try>"
   ```
   The lane regenerates the project, takes build number = the store's latest for this version + 1 (first: 1),
   archives, uploads, and ends with "INTERNAL testers only". Without `first_upload:true` the first upload stops
   with an explanation; that argument is the owner's confirmation of the version, not a switch to add on your own.
9. **Verify.** The lane printed `Uploaded build <n>`. Apple processes a build for 5 to 30 minutes; after that
   `<go> node tools/gloop/store.mjs ios check` reports `<n>` as the latest build and the internal group has it.
10. **Record.** `node tools/gloop/version.mjs tag --target ios --gates <scope from step 4: full, changes or direct> --build <n>`, then
    `git push origin refs/tags/ship/ios/<version>-<n>`.
11. **Report** what was uploaded, to whom, and the by-hand list from the summary.

## Later uploads

Steps 3 to 11. The version stays the same during testing; only the build number goes up, and the lane takes it
from the store. Leave out `first_upload:true`. The plan is usually `changes`; after a version-only commit it is
`direct`. Raise the marketing version (`version.mjs bump --minor` or `<x.y.z>`, commit `release: <version>`)
only when a store release is planned.

## External testers

A separate decision and a separate go, never the default.

1. Owner step `beta-review-contact` is done: the contact file exists on the Mac, the external group exists and
   its name is in `gloop.local.json` (`testflightExternalGroup`), and `release/testflight/description.txt`
   says what the app is.
2. Either with the upload: `<go> node tools/gloop/store.mjs ios beta_external changelog:"…"`, or for a
   build that is already uploaded: `<go> node tools/gloop/store.mjs ios external build:<n> changelog:"…"`.
   `build:<n>` is required, and the checkout must be the commit that build was made from: the lane runs only
   when build `<n>` is one artifact in the build record, built from the tree `release-check` accepts now, and
   its upload is on record (an upload lane that finished, or `confirm`, below). That the commit already
   carries its `ship/ios/…` tag is fine: for this lane the "already released" check is left out, the others
   stay. To send an older build, check out its commit (the tag) first.
3. The first external build of each version goes through Beta App Review, about a day. Say so in the report.
4. If an upload lane fails after the build (most often `beta_external` timing out while Apple processes), the
   build may **be uploaded**. `store.mjs` has recorded the build, not an upload. Do not upload again. Ask the
   store: `<go> node tools/gloop/store.mjs ios confirm build:<n>` (read-only). When the store lists it, the
   upload is recorded; tag the commit and send it out with `external build:<n>`. When it does not, upload the
   recorded IPA with the `upload` lane, or build again.

**Build numbers.** A number names one artifact. The build lane takes one more than both the store's latest
number for the version and the highest number this machine has recorded for it, so a build whose upload failed
keeps its number to itself. `store.mjs` refuses to confirm or send out a number that is recorded with two
different SHA-256.

Not verified against Apple (no lane has been run there): that `confirm` finds a build while it is still
processing; that a build number above the store's latest + 1 is accepted (Apple documents only that it must be
higher than the last one of that version); the wording of the failure when processing times out. And one thing
no record on this machine can show: `confirm` proves that the store has *a* build with that number, and the
record that this machine made only one artifact with it. A build with the same number uploaded from another
machine would look the same. Release from one machine, or check the upload date in App Store Connect.

There is no `external:true` argument: an internal lane cannot be turned into an external one by an extra word.

## What cannot be undone, and what to do instead

- An uploaded build cannot be deleted and its number cannot be reused. A bad build is expired by the owner in
  the web console, and the fix goes out as the next build.
- The first uploaded version cannot be lowered.
- An app record that has had a build must never be deleted: the bundle id becomes unusable.

## Not done by any lane

Creating the app record, uploading store listing text or screenshots, submitting for App Store review, privacy
labels, age rating, the reviewer account. The owner does these in the web console; you draft texts into
`release/` (a change like any other: on a branch, landed before the release; while a release is being prepared
put a draft in your message instead, because an uncommitted file makes the tree differ from the checked one).
The files `release/testflight/description.txt` and `review-notes.txt` start as template text: replace it before
the first external build. A reviewer password never passes through you.

## When it stops before it is done

The owner asked and it did not finish (no go, an open owner step, a red check): if `tools/gloop/features.mjs`
exists, run `node tools/gloop/features.mjs request add --kind release-ios --words "<the owner's words>" --stopped "<why>"`,
commit `features/requests.jsonl`, and `request close <n> --outcome done` once it has gone out and is verified.
