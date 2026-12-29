# Why each mechanism exists

Read this when a step looks like ceremony, or before proposing to drop one. Each line names the class of
incident the mechanism prevents; each was observed in a real long-running project, not imagined.

| Mechanism | Incident class it prevents |
|---|---|
| No status field; status derived from `Feature:` trailers | A stored status had one writer that rarely ran; manifests said "not started" for work merged weeks before |
| `features.mjs handoff` generated, never saved | A hand-written handoff was updated eight times and then went stale for hundreds of commits |
| Run record written at the **start** and end of every phase | A run died mid-build and left a branch with ten commits and "unknown whether any acceptance item is met" |
| `plan.md` and `findings.md` in `.gloop/runs/<id>/` in the main checkout | Plans lived only in an agent's prompt and were lost with the run; worktree cleanup would otherwise delete them |
| `feature-status`: item → test exists → last result | The next session could not tell what was finished inside a half-built feature |
| Acceptance items name their test | "Done" was argued instead of checked; reviews had nothing to check against |
| `Stamp:` trailer equal to the merged tree | Gates were green on one tree and a different tree was merged |
| Reviewer reads the diff and the stamp, does not rebuild | A second full build and device run per review made the loop too slow to follow, so it was skipped |
| Device gates once, at landing, one landing at a time | Parallel device runs on one machine caused load-induced false reds |
| `check-message`: every landing carries every checklist | Per-feature landings collapsed into wave merges whose message had no acceptance evidence |
| One file per feature | Parallel branches all edited one large manifest and conflicted on every landing |
| No plan, no build | A feature whose plan step returned nothing was built blind |
| `pass=false` with no finding still blocks | A reviewer that said "fail" without a finding was read as a pass |
| A decision for the owner holds one feature, not the run | One open question stopped a whole milestone |
| Scheduling by `dependsOn`, not by wave | Features waited for unrelated features of the same wave |
| Bounded fix rounds, then stop | Fix loops that never converged consumed the budget |
| Budget floor defers a feature | Features were started with too little budget left and abandoned half built |
| Preflight by script, including scheduled-run health | Preflight was an agent reading the log; scheduled runs were red for forty days unnoticed |
| Expected agent count and the owner's go | A milestone run starts dozens of agents; nobody had agreed to the cost |
| Cleanup phase after merge, "cleanup owed" in the handoff | Hundreds of leftover worktrees and branches |
| Machine and project specifics only in config | A workflow script carried one machine's path and account names into every prompt |
| `milestones.land` read by script and skill | The script said "merge" while the runbook said only the main session merges |
| Human gates split into "blocks build" and "blocks exit" | Agents idled waiting for a hardware check that only the exit needed |
| Evidence log keeps failed attempts | A failed human check was overwritten by the later pass |
| Kill criterion per milestone | Work pushed on past the point where the scope should have been reviewed |
| Risk sets review depth | A one-line fix paid for the full multi-agent pipeline |
| Owner-verify as a derived state; "needs fix" goes first | Features were "done" that the owner had never looked at |
| Backlog file separate from manifests | Capturing an idea required a full scope-change commit, so ideas were lost or built unasked |
| Sizing rules checked by `validate` | A milestone of three features became thirteen mid-flight |
| Scope change = manifest + decision log in one commit | Acceptance text drifted to match what had been built |
| Meta-tests in the `meta` gate | Conventions that are only written down are not followed for long |
| Other state-keeping skills not initialised here | Two status stores in one repository disagree |
| Spec items with ids, each named by an acceptance item (`spec` piece) | A paragraph of the spec no feature picked up; nobody noticed until a user did |
| `spec-results`, the last gate: a named test must be in what the runners reported | A test file that was never added to the test target ran zero times and counted as proof for weeks; a report matched tests by a naming rule nobody followed and showed them as missing |
| Learnings entry per fix, with the kind of mistake and its guard | A fix landed on one platform, with its test and its note there; the same bug was found on the other platform a week later |
