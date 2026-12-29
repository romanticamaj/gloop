# Milestones

A milestone is a goal, the features that reach it, and the checks that say it was reached. One file per
milestone: `milestones/<id>.json`. Feature details stay in `features/<id>.json`; a milestone only lists ids.

```bash
node tools/gloop/milestones.mjs status              # not_started, in_progress, exit_pending, done
node tools/gloop/milestones.mjs plan <id>           # what a run would build and how many agents
node tools/gloop/milestones.mjs preflight <id>      # the plan plus the checks a run needs
node tools/gloop/milestones.mjs exit <id>           # exit criteria and their recorded evidence
node tools/gloop/milestones.mjs validate            # after any edit in this folder
```

## A milestone

```json
{
  "schema": "gloop.milestone.v1",
  "id": "m1",
  "title": "Lists you can keep",
  "goal": "A signed-in person creates, renames and deletes lists on the phone, and finds them again after reinstalling.",
  "prerequisites": [
    {"text": "Sign-in works on both platforms", "features": ["signin-ios", "signin-android"]}
  ],
  "humanGates": [
    {"id": "copy", "text": "Approve the wording of the empty state.", "how": "Read docs/copy.md, section Lists.", "blocks": "build", "features": ["list-empty-state"]},
    {"id": "phone", "text": "Try the flow on a real phone.", "how": "Install the build, create and rename a list, reinstall, sign in.", "blocks": "exit"}
  ],
  "features": ["list-contract", "list-create-ios", "list-create-android", "list-empty-state"],
  "waves": [["list-contract"], ["list-create-ios", "list-empty-state"], ["list-create-android"]],
  "exit": [
    {"id": "all-gates", "text": "Every gate is green on the integration branch.", "how": "node tools/gloop/check.mjs --all"},
    {"id": "real-phone", "text": "The flow works on a real phone.", "how": "Human gate phone.", "gate": "phone"}
  ],
  "killCriterion": "The sync test cannot be made deterministic after two fix rounds: stop and review the scope with the owner instead of weakening the test."
}
```

| Key | Meaning |
|---|---|
| `goal` | One sentence a user would recognise. |
| `prerequisites` | Each has `text` and either `features` (ids that must be merged) or `milestoneExit` (a milestone whose exit must be met). A script checks them; free text cannot be checked. |
| `humanGates` | Things only a person can do. `blocks: "build"` is settled before building starts (optionally only for the listed `features`); `blocks: "exit"` is collected while building goes on. `how` says exactly what the person does. |
| `features` | Ids from `features/`. A feature belongs to one milestone at most. |
| `waves` | Optional. A reading aid for people: a dependency must sit in an earlier wave. Scheduling follows each feature's `dependsOn`, not the waves. |
| `exit` | At least one. `how` is a command, a test, or a human gate. |
| `killCriterion` | When to stop and review the scope instead of pushing on. `null` only when you have thought about it and there is none. |

There is no `status` key. `exit_pending` means every feature is merged and an exit criterion or an owner
look is still open; building the next milestone can go on meanwhile.

## What is stored, and where

Only facts that git cannot show: who settled a human gate and how, and the evidence for an exit criterion.

```bash
node tools/gloop/milestones.mjs record-gate m1 copy --outcome passed --by "owner" --note "approved as written"
node tools/gloop/milestones.mjs record-exit m1 all-gates --status met --evidence "check.mjs --all: 9 gates ok"
```

They append to `milestones/<id>.evidence.jsonl`, which is tracked: commit it. A check that fails is recorded
as `failed` or `not_met`; trying again adds a line. Nothing shortens what a criterion asks for.

## Ending a milestone

End the feature list with one feature that proves the whole goal in one test (a walkthrough of the user's
path), depending on the others. The exit criteria then point at that test and at the human gates.
