# The feature loop, by hand, phase by phase

Read this before your first feature in a project, and again at verify and at land. It is the same loop the
milestone Workflow runs with subagents; one session can run all of it.

`<id>` is the feature id, `<integration>` is `branches.integration` in `gloop.config.json` (default `dev`).
All `features.mjs` commands are `node tools/gloop/features.mjs …` and work from any worktree; records
are written to the main checkout.

## Review depth by risk

| | `low` | `normal` | `high` |
|---|---|---|---|
| Plan | a few lines in `plan.md` | full plan in `plan.md` | full plan; name what can go wrong for other people's data |
| Build | test first | test first | test first; migrations and access rules get their own tests |
| Review | you, rereading the whole diff against the checklist below | an independent reviewer (below) | an independent reviewer **and** a second review for security and data loss |
| Fix rounds before you stop | 1 | 2 | 2 |
| Owner's look | when `ownerVerify` is true | when `ownerVerify` is true | always |
| New screen | one screenshot per device class in the run directory | same | same |

Raise the depth one step for the first feature on a surface and for anything touching authentication,
access rules, money or stored user data. If a `low` review finds a blocker, treat the rest of the feature
as `normal`.

"Independent reviewer": a subagent that gets the branch name and the feature id, not your summary and not
your opinion of the code. If you cannot start one, do the review yourself after the build phase has ended,
reading `git diff` from the top as if someone else wrote it, and say in the findings that the review was
not independent.

## 1. Plan

```bash
node tools/gloop/features.mjs phase <id> plan --start
node tools/gloop/features.mjs show <id>
node tools/gloop/features.mjs run-dir <id>        # write plan.md in this directory
```

Check each acceptance item: can it be built and tested as written, is it consistent with the others and
with the code, does its test layer exist here. The plan lists, per item, the failing test to write first
(file and name exactly as the manifest has them), then the files to change, in order.

- Fine: `phase <id> plan --end`.
- An item is wrong, or needs a decision: `phase <id> plan --end --outcome blocked --note "<the question>"`
  and follow `decisions.md`. Do not plan around it. No plan, no build.

## 2. Build

```bash
node tools/gloop/worktree.mjs new feature-<id>        # worktree .gloop/worktrees/feature-<id>, branch feature-<id>
node tools/gloop/features.mjs phase <id> build --start --branch feature-<id> --worktree .gloop/worktrees/feature-<id>
```

Work in that worktree, never in the main checkout. The helper (core piece) also links the local config
and gives the worktree its own index for ports. Without it:
`git worktree add .gloop/worktrees/feature-<id> -b feature-<id> <integration>`. One worktree per
feature, at that fixed place, so the review, the landing and a later session all find it. The branch prefix
is `branches.featurePrefix` in `gloop.config.json` (default `feature-`).

Per acceptance item:

1. Write the named test. Run it. See it fail for the right reason. Commit: `test: … (failing)`.
2. Implement until it passes. Commit: `feat: …`.
3. `node tools/gloop/features.mjs result <id> <item-id> pass`

With the `spec` piece, an item that lists spec ids (`features.mjs show <id>` prints them) is built from
those items: read them in `docs/spec/` before writing the test, and take the cases from their text. If an
item of the spec turns out to be wrong or silent, that is a scope change (`decisions.md`), not something to
settle in the test.

Every commit message has `Feature: <id>` in its trailer block (the last paragraph; other trailers such as
a session's attribution lines may stand next to it). Expected values in tests come from outside the code under
test (a published vector, the acceptance text, a separate generator), never from running the code and
pasting what it printed. No sleeps as synchronisation.

Trailers a script reads, in a fix or a feature commit: `Feature: <id>` (the commit belongs to a feature that
is not landed yet, or the owner asked for the fix on a landed one: it re-opens their look), `Stamp: <tree>`
(the tree the gates were green on), `No-Test-Reason: <why>` (a `fix:` commit that touches no test),
`Covers-Fix: <sha>` (the test, or with the `spec` piece the learnings entry, for an earlier fix arrives in
this commit), `No-Parity-Reason: <why>` with the `parity` piece, and `No-Learning-Reason: <why>` with the
`spec` piece (a `fix:` commit that adds no entry to `docs/learnings.md`). For any other fix near a landed feature write `Refs: <id>`: it is for readers, no script
reads it.

Then, with everything committed:

```bash
node tools/gloop/check.mjs --changed --base <integration> --level heavy   # fast and heavy gates: everything except simulators and emulators
node tools/gloop/features.mjs gates <id> --ref feature-<id>               # must exit 0; it names any gate still missing
node tools/gloop/features.mjs phase <id> build --end
```

With the `spec` piece every such check ends with the gate `spec-results`: each test an acceptance item
names must be among the tests the runners of that run reported as passed. Red there means the test did not
run (skipped, not matched by the runner, missing from the project file), whatever `feature-status` says
about it existing. It judges the gates of its own run, so a gate you run by name is named together
with it (`check.mjs --gate ios-ui-phone spec-results`); otherwise `stamp.mjs verify` reports it as not judged.

`gates` lists what a review needs stamped on this exact tree: the non-device gates the change selects and
the gate that holds each acceptance item's test. If it names a device gate (an item's test is a UI test),
run that one gate now: `node tools/gloop/check.mjs --gate <name>`. `feature-status` shows per item which
gate proves it and whether that gate is stamped; a device gate that holds no item's test stays for landing.

The feature's first migration: if `tools/gloop/testdb.sh` is missing, stop and add the `testdb` piece with
the `gloop` skill before writing the migration file.

The check writes a stamp for the exact tree. Any later change needs a commit and another check. Device-level
gates run once, at landing; run one during the build only when an acceptance item's own test lives in it
(`check.mjs --gate <name>`).

## 3. Verify

```bash
node tools/gloop/features.mjs phase <id> verify --start
```

The reviewer is someone who did not write the code: a subagent, or a fresh session. It gets `docs/agent-rules.md`
and not `AGENTS.md`, so the brief carries everything. Fill in every `<…>`; a brief with one left open is not
ready to send. **Rounds count from 0**: the first review is round 0, the review after the first fix round is
round 1 (`findings --round 0`, then `--round 1`).

```text
Independent review of feature <id> ("<title>"), round <n>. You did not write this code; assume it is wrong
until shown otherwise. Change no file. Do not rebuild and do not run the gates.

Required facts
- Branch: feature-<id>. Integration branch: <integration>.
- Round: <n> (0 is the first review). Use this number in step 6.
- Worktree (read only): <absolute path: the line for feature-<id> in `git worktree list`>. Run every command
  below from the main checkout: <absolute path: the first line of `git worktree list`>.
- Gate logs of this branch: <worktree path>/.gloop/logs/<gate>.log. The logs in the main checkout are from
  the integration branch, not from this feature.
- Trailer every commit on the branch must carry in its last paragraph: `Feature: <id>`
- Who records: <"you save the findings and I record the phase" | "you save the findings and record the phase">.
  If I record it, do not start or take over a phase, whatever `features.mjs show` or the handoff suggests.
- Severity: blocker and major stop the landing; minor becomes a follow-up. Only the newest round is read, so
  restate every finding of an earlier round that still holds, minor ones too.

Steps
1. node tools/gloop/features.mjs gates <id> --ref feature-<id>
   Must exit 0. A non-zero exit is a blocker finding that quotes its "NOT stamped" line. Do not run a gate to
   make it pass: that is the builder's job.
2. git diff <integration>...feature-<id>
   node tools/gloop/features.mjs feature-status <id> --ref feature-<id>
3. For each acceptance item: the named test exists; it asserts what the item says, not less; it would fail
   without the change. Decide the last by reading. Only if that is not enough, run that one test with the
   non-test part of the diff reverted in a scratch worktree (git worktree add --detach <dir> feature-<id>),
   removed afterwards. Those are the only tests you run.
4. Check: tests are deterministic; no test, gate or threshold was weakened, skipped or deleted; nothing
   outside the feature changed; `git log <integration>..feature-<id>` shows the trailer on every commit; no
   secret, key or machine path was added.
5. (risk high only) Who can read or change what they should not; what is lost on failure or on a second attempt.
6. Save the findings (an empty array records a clean review):
   echo '[{"severity":"blocker|major|minor","where":"file:line","problem":"…","evidence":"…"}]' \
     | node tools/gloop/features.mjs findings <id> --round <n> --by <your name, e.g. verifier>
Reply with pass or fail and the same findings, each with evidence.
```

The session that sends the brief records `phase <id> verify --start` before and `--end --outcome ok|fail`
after, unless the "Who records" line hands that to the reviewer. Two reviewers of one round use different
`--by` names; each call replaces only that reviewer's findings for the round.

End the phase:

```bash
node tools/gloop/features.mjs phase <id> verify --end --outcome ok     # or: --outcome fail
```

`blocker` and `major` block landing; `minor` becomes a follow-up. A review that says "fail" without a
blocking finding must restate what fails. An empty array records a clean review.

## 4. Fix (only after a failed verify)

`phase <id> fix --start`. Per finding: a test that exposes it, then the fix. If you believe a finding is
wrong, change nothing for it and write why in the fix phase note. Commit, run the fast check again,
`phase <id> fix --end`, then verify again with `--round 1` (the first review was round 0; each fix round
adds one). After the rounds the risk allows, stop: the
feature is reported to the owner with the open findings. It is not landed.

## 5. Land

One feature lands at a time. If another session may be landing, wait for it.

```bash
node tools/gloop/features.mjs phase <id> land --start

# in the feature's worktree
git merge <integration> -m "merge <integration> into feature-<id>" -m "Feature: <id>"   # update (the merge commit carries the trailer too); resolve only mechanical conflicts
node tools/gloop/check.mjs --changed --base <integration> --level all     # the one full run: simulator and emulator gates included
node tools/gloop/stamp.mjs verify --ref HEAD --plan-base <integration>    # must exit 0
```

Write the landing message to a file in the run directory:

```
feat: <title> (<id>)

<output of: node tools/gloop/features.mjs checklist <id> --ref feature-<id> --strict>

Review: <n> fix round(s). Follow-ups: <minor findings, or none>

Feature: <id>
Stamp: <output of: git rev-parse HEAD^{tree} in the worktree>
```

`checklist --strict` must exit 0 (every item ticked, every test named) and
`node tools/gloop/features.mjs check-message <file>` must print `ok`. Then, by the project's landing mode:

- **merge** (default): in the main checkout, on `<integration>`, clean:
  `git merge --no-ff -F <file> feature-<id>`. `git rev-parse HEAD^{tree}` must equal the `Stamp:` line; if
  it does not, `<integration>` moved: `git reset --keep ORIG_HEAD` and start the land phase again.
- **pr**: push the feature branch, open a pull request against `<integration>` with the file as its body,
  wait for its checks, merge with a merge commit whose body is the file. A second red check run on the
  same branch is a stop.

Never push or merge to the production branch here. Then:

```bash
node tools/gloop/features.mjs status          # <id> is done, or awaiting-owner; not in-flight, not merged-unproven
node tools/gloop/features.mjs phase <id> land --end
```

A red gate at landing follows "When a gate is red" in SKILL.md. Minor findings go into `features/backlog.md`
under "Follow-ups from <id>" in a docs commit after the landing, so they are not lost in a commit body.

### Landing several features in one merge

Allowed when features touch the same files and landing them one by one would mean rebuilding and rerunning
the device gates each time. The rule that does not bend: the merge message carries **every** feature's
checklist (`features.mjs checklist <a> <b> <c> --strict`), one `Feature:` trailer per feature and the
`Stamp:` line, and `check-message` passes.

## 6. Clean up

After `phase <id> land --end`:

```bash
node tools/gloop/features.mjs cleanup <id>     # removes the worktree and the merged branch, records the cleanup phase
```

It runs `worktree.mjs rm feature-<id>` and then records the cleanup phase as one closed entry. Do not open the
phase yourself first (`phase <id> cleanup --start`): `worktree.mjs` keeps a worktree whose run record has an
open phase. A refusal means something is uncommitted or not merged, and that is the thing to look at; never
force it. Without `worktree.mjs` the command uses `git worktree remove` and `git branch -d` (never `-D`).
Run records stay in `.gloop/runs/<id>/`. `features.mjs handoff` lists any cleanup still owed.

## 7. The owner's look

For a feature with `ownerVerify: true` (and every `high` one), status is `awaiting-owner` after landing.
First look yourself and attach what you saw ("Looking at the running app or site" in SKILL.md): the
screenshots go into the run record with `features.mjs evidence <id> <file>…`. Then tell the owner what to
look at and how: the build or URL, the steps, what they should see, and where the screenshots are
(`features.mjs show <id>` lists them). Record what they say, in their words:

```bash
node tools/gloop/features.mjs owner-verify <id> --accepted  --words "looks right"
node tools/gloop/features.mjs owner-verify <id> --needs-fix --words "the empty state says the wrong thing"
```

Commit `features/owner-verify.jsonl`. You never record an acceptance the owner did not give. "Needs fix"
makes that feature the next thing to do (`features.mjs next`), by the small loop, with `Feature: <id>` on
the fix; after it lands the owner looks again.

## 8. Looking at the running app or site

Tests say the behaviour holds; they do not say the screen looks right. For every new or visibly changed
screen, and before every owner's look, look yourself and attach what you saw. Run these in the feature's
worktree before landing (the main checkout does not have the feature yet), in the main checkout after:

```bash
bash apps/ios/scripts/sim.sh phone launch -<argPrefix>_RESET YES -<argPrefix>_TODAY 2026-01-15
bash apps/ios/scripts/sim.sh phone screenshot .gloop/shots/<id>-ios-phone.png
bash apps/android/scripts/emu.sh launch phone RESET=YES TODAY=2026-01-15
bash apps/android/scripts/emu.sh screenshot phone .gloop/shots/<id>-android-phone.png
bash web/scripts/look.sh .gloop/shots / /<path>          # production build, never the dev server; writes home-1280x800.png …
LOOK_VIEWPORT=390,844 bash web/scripts/look.sh .gloop/shots /   # phone width: home-390x844.png
node tools/gloop/features.mjs evidence <id> .gloop/shots/<file>.png --item <item-id> --note "<what it shows>"
```

The app must have been installed by a UI gate run on that device; repeat for `tablet` when layout changed.
Open each PNG and read it: wrong text, clipped or overlapping elements, a blank screen. `evidence` copies
the files into the run record, and `features.mjs show <id>` lists them for the owner. Not while a gate is
running in any worktree: these commands take no lock.
