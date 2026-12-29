# Scope changes, decisions, and red gates

Read this when what will be built has to change, when a step is blocked on a decision, or when you want to
get past a red gate.

## Scope change protocol

A scope change is any of: add a feature, split one, defer one, reword or remove an acceptance item, change
a `risk`, move a feature between milestones, change an exit criterion.

It is always **one docs commit that changes the manifest and `docs/decisions.md` together**:

1. Make the manifest change (`features.mjs add | split | defer`, or by hand), then `features.mjs validate`
   (and `milestones.mjs validate`).
2. Add a dated entry to `docs/decisions.md`: what changed, why, the alternative that was rejected and why,
   and who decided, in one of the two fixed phrases below.
3. Commit both as `docs: <what changed>`. It lands on the integration branch before the build that depends on it.

Not a scope change: an idea. It goes to `features/backlog.md` in one line and interrupts nothing.

A feature in flight whose acceptance item turns out wrong: end the phase as blocked, make the scope change
on the integration branch, update the feature branch from it, continue. The builder never rewords the item
inside the feature branch to match what was built.

## Who decides

The fixed phrases, so decisions can be found with a search:

- `Decided by the owner, <date>`
- `Decided by <who>, delegated by the owner, <date>` (an agent or a person acting under a standing
  delegation the owner gave; name the delegation)

The ladder for a blocked decision:

1. **The documents.** `docs/decisions.md`, the manifest, the spec if there is one. Most questions were answered already.
2. **A delegate, if the owner has set one up** for this kind of question (for example "ask the planning
   agent first"). The delegate answers in a docs commit as above, with the delegated phrase and the
   rejected alternative. The owner may overrule any of it later.
3. **The owner.** One question, the options, what each costs, your recommendation. Meanwhile build what
   does not depend on the answer.

A delegated decision never covers the list below, whatever the delegation says.

## Never delegated

- Secrets, keys, certificates, tokens: creating, reading, storing, rotating.
- Spending money: paid services, plans, store fees, machines.
- Repository and service settings: branch protection, collaborators, webhooks, project configuration on a host.
- Deploys, uploads, store submissions, and anything that moves the production branch (`gloop-ship`, with the owner's go each time).
- Reversing a recorded decision.
- Accepting a feature marked `ownerVerify`, and settling a human gate.
- Lowering, skipping or removing a gate, a threshold or an acceptance item.
- Running a multi-agent milestone run: the agent count needs the owner's go.

Subagents hold none of these and never run `tools/gloop/go.mjs`. They return `blocked` with the reason.

## A gate is red

In order:

1. Read the log of the gate that failed. Name the failing test or step.
2. Decide which it is:
   - **your change broke it**: fix it, test first;
   - **it is broken on the integration branch too** (run the same gate there, or read the last stamp): it
     is not yours. Fix it on the integration branch by the small loop, then update your branch;
   - **it hung**: the check runner kills a hang, retries once and reports it as a hang. A second hang is a
     machine or tool problem: `doctor.mjs`, then the owner;
   - **a tool, device or environment is missing**: that is red. Set it up or ask; do not skip the gate;
   - **flaky** (passes on a rerun with no change): a test reading state too early, until shown otherwise.
     Fix the cause by waiting on the real condition. It is its own fix.
3. Stop and report to the owner when the same gate is red twice on one branch after a fix attempt, when the
   cause is outside the repository, or when the only way forward you can see is one of the forbidden moves.

Forbidden without the owner's ruling recorded in `docs/decisions.md` first: lowering a threshold; raising a
timeout, a retry count or a tolerance; marking a test skipped or expected-to-fail; deleting or loosening a
test; removing a path from the gate table or adding a path rule that selects fewer gates; passing a flag
that skips a gate; landing "with a note". If the owner rules for one of these, the decision entry names the
gate, the reason and the date it will be revisited.

## Kill criterion

A milestone's kill criterion is a decision the owner made in advance: when this happens, stop and review
the scope. When it comes true, stop the milestone, tell the owner which criterion and the evidence, and do
not weaken the criterion to keep going.
