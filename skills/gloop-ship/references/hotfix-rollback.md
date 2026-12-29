# Hotfix and rollback

Read this when production is broken, or when something just released must be undone.

First decide which one. **Rollback** puts the previous version back; it is fast and loses the new release.
**Hotfix** repairs the released version; it takes longer and keeps the release. When users are being harmed
now, offer the rollback first and hotfix afterwards. The owner chooses. Both always need a go in this session;
`release.webAutoRelease` never covers them.

## Hotfix (website)

The integration branch may already contain unreleased work, so a hotfix starts from what is live.

1. `git fetch origin && git switch -c hotfix/<name> origin/<production>`
2. Reproduce with a failing test, then fix. The commit is `fix(<scope>): …` and touches a test, or carries a
   `No-Test-Reason:` trailer that the owner accepts.
3. Push the branch: `git push origin hotfix/<name>`, then `git fetch origin`. The checks look at the remote.
4. Gates on the hotfix tree: `node tools/gloop/release-plan.mjs --target web`, then the command it prints.
5. `node tools/gloop/release-summary.mjs --target web --hotfix`; show it; **go**. `--hotfix` changes one
   check only: the commit must descend from the pushed production branch instead of sitting on the integration
   branch. The stamp, the ledger, the pushed and the fix-names-its-test checks stay.
6. Release exactly that commit:
   ```bash
   node tools/gloop/go.mjs --go "<owner's words>" --what "hotfix website <sha>" -- node tools/gloop/release-web.mjs hotfix --expect <sha>
   ```
7. `node tools/gloop/prod-check.mjs --configured --expect <sha> --wait 300` (the script prints the line).
8. **The same day:** merge the hotfix into the integration branch through the normal landing path. Until then
   the push of the next ordinary release is rejected (not a fast-forward), which is intended: an unmerged
   hotfix would be silently reverted by the next release. Never answer that rejection with a force push.

Hotfix of a backend function: same idea; push the hotfix branch, check it out, deploy with
`backend-deploy.mjs fn <name>` and a go, verify, write the ledger (`backend-deploy.md`), merge back.

Hotfix of an app: there is no fast path. A fixed build goes through the same upload procedure with a higher
build number; store review time applies. If the damage is server-reachable, fix or switch it off on the server.

## Rollback, per surface

| Surface | Command (through `go.mjs`, after a go) | Verify | What it does not undo |
|---|---|---|---|
| Website | host's "promote previous deployment" (the host's own command or dashboard; not verified here), **or** `node tools/gloop/release-web.mjs rollback --expect <previous release sha>` | `prod-check.mjs --configured --expect <previous release sha>` | a backend change released with it |
| Function | `node tools/gloop/backend-deploy.mjs fn <name> --at <previous commit>` (it deploys from a temporary worktree at that commit) | health check | data it already wrote |
| Worker | `node tools/gloop/backend-deploy.mjs worker <name> --at <previous commit>` | health route | data it already wrote |
| Migration | none. Write a forward migration that restores the old shape; destructive ones follow their restore plan | `prod-migrations.sh list`, RLS smoke | dropped data, unless restored from backup |
| Secret | set the previous value again (the owner has it; you do not) | name listed | requests that failed meanwhile |
| TestFlight build | cannot be deleted. The owner expires it in the console; upload a fixed build | | the build number |
| Play test release | the owner halts the rollout or promotes the previous release in the console | `store.mjs android status` | the versionCode |

`release-web.mjs rollback` is the only force push this skill ever does. `--expect` names the commit production
will point at afterwards, so the owner's go and the permission prompt are for that commit. It needs the owner's go, goes only to
a commit that was live before (an ancestor of the current production head), and uses `--force-with-lease`
pinned to the exact head it replaces. A production branch whose protection forbids force pushes (as it should)
rejects it: then use the host's promote, which changes no history, or release a revert commit the normal way.
After a website rollback the integration branch still contains the bad commit: revert or fix it there before
the next release, or the next release puts it back.

After a backend rollback do **not** write the ledger. What is live is now older than the repo, and
`ledger.mjs --check` says so (the item shows as changed and not deployed) until the fix is deployed; that red
line is the reminder. Note in the rollout file or `docs/decisions.md` what was rolled back and why, and add a
test that would have caught the problem before releasing again.

## What you never do here

- Roll back because a post-deploy check is red, without asking.
- "Fix" production by editing something in a console or running SQL by hand outside `go.mjs`.
- Skip the stamp because it is urgent. A hotfix that breaks more is the common second incident.
