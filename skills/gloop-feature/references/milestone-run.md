# Milestone run: many features, subagents

Read this when several features are to be built in one go, with subagents or the Workflow tool. Needs the
`milestones` piece (`tools/gloop/milestones.mjs`, `.claude/workflows/gloop-milestone.js`, the project
skill `.claude/skills/gloop-milestone/`). If they are missing, install the piece with the `gloop` skill.

The project skill `gloop-milestone` is the procedure. This file is what it does not say.

## Before the run

```bash
node tools/gloop/features.mjs handoff
node tools/gloop/milestones.mjs preflight <milestone>
```

Preflight is a script, not an agent reading `git log`. It reports, from git and the config: the checkout is
the main one, on the integration branch and clean; prerequisites; human gates that block the build; each
configured scheduled run is healthy (`milestones.scheduledHealth` in `gloop.config.json`: a list of
`{name, cmd}`, each a read-only command that exits 0 when the last scheduled run was green); features that
resume from an earlier session; cleanup owed. A `PROBLEM:` line means no run.

Scheduled checks gate no merge, so nobody looks at them. Preflight is where they are looked at. If the
project has a nightly and `scheduledHealth` is empty, add the check before the first run.

## The agent count and the owner's go

`preflight` prints `Expected agents: <min> … at most <max>`. Per feature: plan, build, review, land (4);
`high` adds a second reviewer (5); every fix round adds a fix and the reviews again. Tell the owner the two
numbers and wait for a yes. The Workflow refuses to start without `go` (their words) and `agents` (the
maximum they agreed to), and stops if the plan has grown past it.

Also needed once per machine: "Dynamic workflow size" in Claude Code's `/config` at least as large as the
maximum; and for headless runs an allow rule `Workflow(gloop-milestone)` in the settings (not added by
default; add it only when the owner wants unattended runs).

A token budget set for the turn is respected: a feature that would start with less than
`milestones.budgetFloor` left is `deferred`, not half built.

## What one feature costs

The run is priced for projects where a full gate run is slow (device tests, native builds):

- the builder runs the fast gates and produces the stamp;
- the reviewer reads the diff and checks the stamp for the exact tree. It does not rebuild;
- simulator and emulator gates (level `device`) run once per feature, at landing, and landings are one at a
  time; the build step runs levels `fast` and `heavy`, and one device gate only when an item's test lives in it.

So the wall-clock cost of a feature is about one build, one read-only review per round, and one full gate run.

## Without the Workflow tool

The same run by hand: for each feature in the order `preflight` printed, run the feature loop
(`feature-loop.md`). You may give the build of independent features to subagents, each in its feature's own
worktree, with these rules:

- brief each one with the feature id, the branch name, the plan file, and the rules block below; not with your summary of the code;
- reviews go to a different subagent than the one that built;
- you land, one feature at a time, yourself;
- a subagent's "done" is a claim. `features.mjs feature-status <id>` and `stamp.mjs verify` are the facts.

Rules block for every subagent (the Workflow sends the same):

> Never deploy, upload, publish or release; never push to the production branch; never run
> `tools/gloop/go.mjs`; never read, print or store a secret; never change repository or service
> settings; never spend money. Never lower a threshold, raise a timeout or retry count, skip, delete or
> weaken a test or a gate. Do not edit manifests under `features/` or `milestones/`. Return `blocked` with
> the reason instead of guessing when a decision is the owner's, a new dependency or paid service would be
> added, or the same gate is red twice. Record every phase with `features.mjs phase` at its start and its end.

The project's permission rules and hooks apply to subagents too: a deploy or upload command that does not
go through `go.mjs` is caught by the guard hook when it is written in one of the listed spellings. That is a
seat belt against accidents, not a boundary; the brief still says it, and the real stop is the permission
prompt and what the owner set up on the remote.

## Who lands

`milestones.land` in `gloop.config.json`: `"agent"` (the run's land step merges into the integration
branch) or `"main"` (the run stops at `verified`; you land each feature by hand). `milestones.landing`:
`"merge"` (local merge commit; the trust anchor is the stamp for the merged tree) or `"pr"` (pull request
against the integration branch, hosted checks as well). `milestones.pushIntegration` says whether a merge
is pushed. Nothing in a run touches the production branch.

## After the run

In the project skill, step 4. The points people skip: follow-ups go into `features/backlog.md` (a finding
that lives only in a commit body is lost); owner-verify answers are recorded in the owner's words; exit
criteria that need the owner are handed over with exact steps, and their result is recorded with
`milestones.mjs record-exit`, a failed attempt too.

A milestone whose features are all merged but whose exit criteria are open is `exit_pending`. The next
milestone can start; the pending items stay in every handoff until they are recorded.

## Stop the whole run

- The milestone's kill criterion has come true: stop and review the scope with the owner. Do not weaken the criterion.
- A feature that others depend on failed twice.
- A gate is red on the integration branch itself: fix that first, by the small loop.
- Any step would need a secret, a setting, money, a deploy or an upload.

## Not verified

The Workflow script's control flow is tested in a stand-in runtime (`test/workflow.test.mjs` in the piece).
It has not been run in Claude Code's Workflow tool, and landing mode `pr` has not been exercised against a
hosting service. Treat the first real run as a trial: one `low` risk feature, with `milestones.land` set to `"main"` in
`gloop.config.json` so the run stops at `verified` and you land by hand.
