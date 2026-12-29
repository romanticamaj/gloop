# Resume: cases the short procedure does not settle

Read this when the resume steps in SKILL.md left a question. The tools are the same three:

```bash
node tools/gloop/features.mjs handoff
node tools/gloop/features.mjs feature-status <id>
node tools/gloop/doctor.mjs --resume          # core piece: reports leftovers, removes nothing
```

`features.mjs show <id>` prints the phase history, including phases a dead session left open.

## Reading the Phase line

| Handoff says | What happened | You do |
|---|---|---|
| `stopped inside plan` | died while planning | Read `plan.md` if it is there; finish it or write it; end the phase |
| `stopped inside build` | died while building | `feature-status`; continue test-first from the first item without a green test, in the recorded worktree; never restart |
| `stopped inside verify` | died while reviewing | Reviews change nothing: run the review again from the top |
| `stopped inside fix` | died in a fix round | `findings.md`, newest round; continue per finding |
| `stopped inside land` | died while landing, and the feature is not on the integration branch | Start the land phase again from its first step; every step is safe to repeat |
| `stopped inside cleanup` | merged, leftovers remain | Do the cleanup; "Cleanup owed" in the handoff lists it |
| `<phase> ended ok` | stopped cleanly between phases | The Next line names the next phase |
| `<phase> ended blocked` | waiting for an answer | The note has the question. Get the answer (`decisions.md`); do not build around it |
| `<phase> parked` | set aside on purpose (`--outcome parked`), with the reason and, when given, who did it | Not dead and not waiting on the owner. When the reason is gone: `phase <id> <phase> --start --note resumed`, then `feature-status`. While it holds, `next` also names the next ready feature |
| `a branch exists but no phase was recorded` | someone worked without recording | `feature-status`, read the branch log, then record the phase you take over |

## The worktree

- **It exists and has uncommitted files.** Read `git status` and `git diff` there. That diff is the step
  that was in progress. If it matches the plan and the tests it touches make sense, keep going from it. If
  you cannot tell what it was doing, `git stash push -u -m "dead session, <date>"` and continue from the
  last commit; say so to the owner. Do not delete it and do not commit it unread.
- **It is gone but the branch exists.** Make a new worktree for the branch and continue.
- **Neither exists but there is a run record.** The work is lost or was never committed. Read `plan.md`,
  start the build phase again, and tell the owner.
- **The head moved since the phase started** (the handoff shows both): commits were made in that phase.
  Read them with `git log <start>..<branch>`; they are part of what is done.

## Results that are "stale"

A result is recorded for one commit. As soon as the next commit is made, `feature-status` shows the earlier
item as `[ ]` with `stale: pass recorded at <old>, head is now <new>`, and lists it under "passed at an
earlier commit". This is the normal state in mid-build, not a regression: the item is finished and is not
redone or re-recorded. `stamp: no stamp for this exact tree` is equally normal before the build's last check. The check at the end of the build (`check.mjs --changed --base <integration> --level
heavy`) produces a stamp for the head, and every item whose own gate is in that stamp then reads green at
once. `feature-status` names the gates: `stamped on this exact tree: … · not stamped: ios-ui-phone (device)`.
A device gate that holds no item's test stays unstamped until the land phase; that is expected. An item whose
test is a UI test needs its one device gate run in the build (`check.mjs --gate <name>`); `features.mjs gates
<id>` says which. Never re-record a result to make an item read proven.

Gate logs are per worktree (`<worktree>/.gloop/logs/`); stamps and run records are in the main checkout.

The item to continue with is the first one under "test not written yet".

## Record and git disagree

Git wins. Examples: the record says land ended ok but no commit on the integration branch has
`Feature: <id>` (the merge was undone, or the trailer is missing: look at the merge commit); the feature is
`merged-unproven` (the landing commit has no `Stamp:` trailer, the trailer names another tree, or a named
test is not on the merged tree). Say what disagrees and repair the cause: a missing test is a small-loop
fix with `Feature: <id>` and a `Stamp:` trailer. Do not edit the record file by hand.

## Leftovers from the dead session

`doctor.mjs --resume` reports: stale locks, orphan gate processes, simulators or emulators this project
started (the Devices section), containers with this project's prefix, worktrees of merged branches. It
removes nothing; a line that says `not checked` means the project has no such resource configured. Read the
list, then `doctor.mjs --resume --clean` removes this project's leftovers; it never
removes a worktree whose feature has an open run record. If the script is not installed, check `git worktree list` and ask the owner before stopping any
process or device you did not start in this session.

## A second machine or a fresh clone

Run records and stamps are machine-local (`.gloop/` is untracked). On another machine the handoff still
shows everything git knows: what landed, which feature branches exist on the remote, what waits on the
owner. A branch without a record shows as "a branch exists but no phase was recorded"; `feature-status`
on that branch tells you how far it got.

## Several features in flight

Finish in dependency order (`features.mjs next` picks one). If two belong to different sessions that may
still be alive, ask the owner before taking one over: a phase that "never ended" looks the same whether
its session died or is still working.
