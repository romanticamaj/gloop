---
# gloop-engine
name: gloop-milestone
description: Run one milestone of this project with subagents - every remaining feature planned, built test-first in a worktree, reviewed, landed one at a time on the integration branch, then the exit check. Use when the owner says "run the milestone", "run m1", "build the rest of the milestone", "run these features in parallel". States the expected agent count and waits for the owner's go before it starts. Never deploys or uploads.
argument-hint: "<milestone id> [feature ids…]"
---

# Run a milestone

Arguments: `$ARGUMENTS` (a milestone id, optionally feature ids to run only those).
No argument: `node tools/gloop/milestones.mjs next` names the milestone.

The run lands features on the integration branch. It never deploys, uploads, pushes the production branch
or runs `tools/gloop/go.mjs`; releasing is a separate request from the owner.

## 1. Preflight (you, in the main checkout)

```bash
node tools/gloop/features.mjs handoff
node tools/gloop/milestones.mjs preflight <milestone> [--features a,b]
```

Every `PROBLEM:` line must be gone before a run starts. Fix what is yours to fix (a dirty tree, cleanup
owed, a red scheduled run) and run it again. Stop and ask the owner when the problem is theirs:

- a human gate that blocks the build is pending: put its `text` and `how` to the owner, then record the
  answer with `node tools/gloop/milestones.mjs record-gate <milestone> <gate> --outcome passed|failed --by "<who>" --note "<their words>"`
  and commit the evidence file;
- a prerequisite is not met;
- the kill criterion in the notes has come true.

## 2. Get the owner's go

Tell the owner, in one message: the features that will be built, the ones left out and why, and the line
`Expected agents: <min> … at most <max>`. Wait for their answer. Their words go into the run as `go`.
A go covers this run of this milestone at this count; a larger count needs a new go.

## 3. Run

If the Workflow tool is available:

```
Workflow name: gloop-milestone
args: {"milestone": "<id>", "go": "<the owner's words>", "agents": <max they agreed to>,
       "preflight": <the JSON printed by: milestones.mjs preflight <id> --json>}
```

Add `"features": ["a", "b"]` to run only some, and pass the same list to preflight. Wait for the result; do
not poll. If it stops with `stopped: "consent"`, the count grew: go back to step 2.

If the Workflow tool is not available, or the run is small, do the same by hand: for each feature in the
order preflight printed, follow the feature loop of the `gloop-feature` skill
(`references/feature-loop.md`, "By hand, phase by phase"). Land one feature at a time.

Who merges is the config value `milestones.land` in `gloop.config.json`: `"agent"` (the land step of the
run merges) or `"main"` (the run stops each feature at `verified`, and you land it by hand with the landing
steps of the feature loop).

## 4. Read the result

| Result | Meaning | What you do |
|---|---|---|
| `stopped: "preflight"` | a problem appeared between step 1 and the run | fix it, start again |
| feature `merged` | on the integration branch with its checklist and stamp | nothing; it is in the handoff |
| feature `needs_decision` | an acceptance item cannot be built as written | take the question up the delegation ladder (`gloop-feature`, scope change); the answer is a docs commit; run that feature again |
| feature `failed` | findings left after the fix rounds, a gate red twice, or a blocked step | read the reason and `.gloop/runs/<id>/findings.md`; decide; run again with `features: [id]`. Run a failed feature again once. A second failure goes to the owner |
| feature `skipped` | something it depends on did not merge | run it after that lands |
| feature `deferred` | the token budget ran low | run it again later |
| feature `verified` | reviewed, not landed (`milestones.land` is `main`, or `land: false`) | land it by hand |
| `exit.criteria` `needs_owner` | a device, an account, a long run or a judgement | give the owner the exact steps; record their result with `milestones.mjs record-exit` |

Then, in this order:

1. `node tools/gloop/features.mjs handoff` and read it. It is the report; do not write another.
2. Put each entry of `followUps` into `features/backlog.md` under "Follow-ups from `<feature>`", in a docs commit.
3. Ask the owner to look at each feature in `ownerVerify`, and record each answer with
   `node tools/gloop/features.mjs owner-verify <id> --accepted|--needs-fix --words "<their words>"`.
4. Report to the owner in one short message: merged, failed and why, what waits on them, the milestone's status.

## Stop the whole run and tell the owner when

- the kill criterion of the milestone comes true;
- a feature that others depend on has failed twice;
- any step would need a secret, a repository or service setting, money, a deploy or an upload;
- a gate is red on the integration branch itself.

Never lower a threshold, skip a gate or weaken an acceptance item to keep the run moving.
