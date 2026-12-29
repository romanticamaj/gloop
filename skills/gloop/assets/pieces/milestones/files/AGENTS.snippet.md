## Milestones

- Milestones live in `milestones/<id>.json`, list feature ids and have no status field; `node tools/gloop/milestones.mjs status` derives it. [enforced: tools/gloop/test/milestones.meta.test.mjs]
- Human-gate outcomes and exit evidence are the only stored facts, written by `milestones.mjs record-gate` / `record-exit`; a failed check is recorded too. [enforced: tools/gloop/milestones.mjs]
- A milestone run (project skill `gloop-milestone`) states its agent count first and needs the owner's go. [enforced: .claude/workflows/gloop-milestone.js]
- A milestone run never deploys, uploads or pushes the production branch. [enforced: tools/gloop/test/milestones.meta.test.mjs]
