# Intake: from a goal or a list to feature manifests

Read this when the owner hands you a goal ("people can share a list"), an idea, or a list ("here are 25
features"). The output is manifests under `features/` (and one milestone manifest when there are more than
about ten), approved by the owner **once**, before anything is built.

## Steps

1. **Read what exists.** `node tools/gloop/features.mjs status`, `features/backlog.md`,
   `docs/decisions.md`. Some of the list is usually already built, already deferred, or already decided.
2. **Sort each line of the list** into one of four:
   - a feature (someone can say how to tell it works);
   - several features (see Sizing);
   - not yet a feature: nobody can write its acceptance items. It goes to `features/backlog.md` with what is unknown;
   - not a feature at all: a bug (small loop), a setup task (`gloop` skill), a release task
     (`gloop-ship`). If it will not be done in this session, record it so the next session sees it:
     `features.mjs request add --kind setup|release-web|release-ios|release-android|backend-deploy|other --words "<the owner's words>" --stopped "<why it is not done yet>"`.
3. **Write the acceptance items first**, before titles and order. For each feature, 1 to 5 items, each a
   sentence two people would judge the same way, each naming its test layer and the test that will prove it
   (`features/README.md` has the format). If you cannot name the test, you do not understand the item yet: ask.
   No spec document is required. When the project has one, add `specRefs`.
   **With the `spec` piece** (`tools/gloop/spec.mjs` exists) the spec comes first: run
   `node tools/gloop/spec.mjs list`. Every item it marks `NO TEST` ends up named by the acceptance item that
   proves it (`"spec": ["AUTH-1"]` in the manifest; with `features.mjs add`, a last part of `--accept`:
   `… | <text> | AUTH-1, AUTH-2`), or is marked `(later)` in the spec with the owner's agreement. A wish that
   is in no spec item gets its item written first (`docs/spec/README.md`), then its feature. One spec item
   may need several acceptance items; one acceptance item may prove several spec items.
4. **Slice** by the rules below, set `dependsOn`, set `risk`, set `ownerVerify`, and set `order`: the
   owner's build order as a whole number (10, 20, 30 …; `features.mjs add` gives the next one by default,
   `--order <n>` sets it). `features.mjs next` takes the ready feature with the lowest `order`; a feature
   without one comes after all that have one. Dependencies still win over order.
5. **Write the manifests** with `features.mjs add` or by hand, one file per feature, then
   `node tools/gloop/features.mjs validate`. Fix every error; read every warning. A complete `add`:
   ```bash
   node tools/gloop/features.mjs add home-photos --title "Photos on the home page" --surface web --risk normal \
     --accept "three-photos | e2e: web/e2e/home.spec.mjs :: shows three photos | The home page shows three photos" \
     --accept "captions | unit: web/test/unit/captions.test.mjs :: caption text | Each photo has its caption" --owner-verify
   ```
   `--title` and at least one `--accept "<item-id> | <layer>: <test file> :: <test name> | <text>"` are required.
6. **More than about ten features, or more than one session will work at a time:** group them into a
   milestone (`milestones/README.md`; install the `milestones` piece with the `gloop` skill if
   `tools/gloop/milestones.mjs` is missing). Give it a goal sentence, human gates, exit criteria and a
   kill criterion. End it with one feature that proves the whole goal in one test.
7. **Show the owner the cut, once.** One message with: the features in build order with their acceptance
   items, what went to the backlog and why, what you split and why, every `high` risk feature, every item
   that is `manual`, every human gate, and the questions only they can answer. Ask for one answer: approved,
   or the changes.
8. **Land the cut** as one docs commit: the manifests plus an entry in `docs/decisions.md`
   ("Feature cut for <goal> approved by the owner, <date>" and anything they changed). Building starts
   after this commit, not before.

Done when `features.mjs validate` prints `ok`, `features.mjs next` names the first feature, the approval is in
`docs/decisions.md`, and, with the `spec` piece, `node tools/gloop/spec.mjs check` is green: no spec item is
left without a test or a `(later)`.

## Sizing

A feature is one branch that one session plans, builds, gets reviewed and lands, with at most two fix
rounds. Split when any of these holds:

| Signal | Split into |
|---|---|
| More than 5 acceptance items | one feature per group of items that could ship alone |
| Two platforms that each need their own code | contract, platform A, platform B (below) |
| The title has "and" joining two things | one each |
| A schema, access-rule or API change plus the screen that uses it | the contract first, then the screen |
| A device run and code on more than one layer | the logic with unit tests, then the screen with its UI test |
| You expect more than two fix rounds | the risky part alone, first |

`features.mjs validate` warns on the first two. `features.mjs split <id> --into a,b` does the file work.

Do not split below "one thing a user or a caller can observe". A feature whose only acceptance item is
"the function exists" is too small; merge it into the feature that uses it.

## A feature on two platforms

Three features, in this order:

1. **Contract** (`backend` or `shared`): migration, endpoint, shared test vectors. Skip when nothing is shared.
2. **Platform A**: logic, screen, tests. Behaviour decisions are made here and written into its acceptance text.
3. **Platform B** (`dependsOn` A): the same behaviour against the same vectors. It decides nothing new.

When the project has the parity table, B's landing closes the row, and a milestone does not exit with an open row.

## Risk

`low`: copy, layout, one contained acceptance item. `normal`: most features. `high`: sign-in, access
rules, payments, migrations, deletion, other people's data.

Raise by one step: the first feature on a new surface; anything touching authentication, access rules,
money or stored user data; anything the owner called worrying. Never lower a risk to save review time; that
is the owner's call and a decision-log entry.

## Owner verify

Set `ownerVerify: true` when a test cannot say whether it is right: anything the user sees for the first
time, wording, and every `high` risk feature. The owner's answer is recorded with
`features.mjs owner-verify`; "needs fix" puts that feature ahead of all new work.

## Later changes

A new idea mid-flight goes to `features/backlog.md` in one line; it does not interrupt the feature in
flight. Adding, splitting, deferring or rewording follows `decisions.md` (scope change).
