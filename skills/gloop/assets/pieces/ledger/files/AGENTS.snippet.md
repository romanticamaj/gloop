### Deployed backend = repo
- `node tools/gloop/ledger.mjs --check` must exit 0 before `{{PRODUCTION_BRANCH}}` moves or an app release goes out. [enforced: tools/gloop/ledger.mjs]
- Functions and Workers are deployed, and rolled back, only with `node tools/gloop/backend-deploy.mjs fn|worker <name> [--at <rev>]` through `tools/gloop/go.mjs`; never the bare CLI. [enforced: tools/gloop/backend-deploy.mjs]
- Production migrations: `bash tools/gloop/prod-migrations.sh apply <version>` through `tools/gloop/go.mjs`; it refuses a file that is not committed and pushed. `prod-migrations.sh list` and `fn-live-diff.sh` only read. [enforced: tools/gloop/prod-migrations.sh]
- Right after a deploy, an applied migration or a secret that was set: `ledger.mjs --write <item> --rollout <file>`, then commit `ops/backend-deployed.json`. Never after a rollback. [unenforced {{TODAY}}]
- Each backend change that touches production has `ops/rollouts/<date>-<name>.md` (copy `ops/rollouts/TEMPLATE.md`): ordered steps, what breaks if reversed, who said go. [unenforced {{TODAY}}]
