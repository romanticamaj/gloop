# Website release

Read this when releasing the site, or when the check after a deploy is red.

The site is deployed by the hosting provider when the production branch moves. The procedure for moving it is
one script, `tools/gloop/release-web.mjs`: it re-runs every check, refuses when anything is red, and pushes
exactly the commit named on its command line. A raw `git push … <production>` is never the procedure, with or
without `go.mjs`. The script is a procedure, not a lock: what stops the branch from moving another way is
branch protection on the remote (owner step `branch-protection`).
Names: `branches.integration` and `branches.production` in `gloop.config.json` (defaults `dev` and `main`);
the production address is `web.url` there; the remote is `release.remote` (default `origin`).

## Steps

1. **Be on the commit to release.**
   ```bash
   git remote get-url origin        # fails → no remote (owner step git-remote): skip the fetch, go on to the summary
   git fetch origin && git switch <integration> && git pull --ff-only && git status --short
   ```
   Empty status. The commit must be pushed: `release-check` looks only at the remote's branches, and a commit
   that exists only on this machine is blocked (`integration`, `pushed`). Without a remote nothing can be
   released, but do not stop here: steps 3 to 5 still run, and the summary lists the remote with every other
   blocker in one place. Then stop (see "When the release stops before step 7").
2. **Production address.** `node tools/gloop/conf.mjs get web.url` prints an `https://` address (`prod-check.mjs`
   and the summary both read it from there). Empty: the
   owner names it (owner step `web-domain`), then `node <gloop skill>/scripts/gloop.mjs set web.url=https://…`
   and land that commit. Without it the summary is "no go": nothing could verify the release.
3. **Plan.** `node tools/gloop/release-plan.mjs --target web` prints the scope (`full`, `changes` or
   `direct`), the reasons and the command that runs the gates. The first release has scope `full`, and so has
   one after a week without a full run or after a change to tooling or dependencies. `full` for the website is
   every gate that covers the website: the always-gates, the gates its own files select (unit and browser
   tests) and the gates shared files select (backend, test database), by the path rules of `gates.json`. The
   apps' simulator and emulator gates are not among them; the plan names what it left out. Why not less: a first
   release has nothing earlier to compare with, so "what changed" cannot shrink the list.
4. **Run the gates** with the command it printed (`node tools/gloop/check.mjs --gate <the listed gates>`). Read the exit code. Green writes the stamp for this tree. Red: fix the cause on
   a feature branch, land it, start again at step 1. A changed tree needs a new run.
5. **Summary.** `node tools/gloop/release-summary.mjs --target web` (it runs `release-check`; each BLOCKED
   line names its fix). Add `--blocker "<text>"` for anything only a person knows. Show the output unchanged;
   it is English, so when the owner's report language is another, add a short version in that language below it.
   The `ledger` line means a backend change in the repo is not deployed: do the backend deploy first
   (`backend-deploy.md`), commit the ledger, start again at step 1.
6. **Consent point.** Ask the owner, with the summary in front of them. Wait for a yes in this session.
7. **Release.** The summary's Consent line holds this command with the full commit id filled in; copy it.
   ```bash
   node tools/gloop/go.mjs --go "<the owner's words>" --what "release website <sha>" -- node tools/gloop/release-web.mjs release --expect <sha>
   ```
   The permission prompt that follows is the owner's consent, and it shows the commit. `--expect <sha>` (the
   full id, or a short one that names one commit; never a branch name) is what the owner said yes to: if another
   commit has landed since, the script refuses and you show the owner the new summary. The script fetches,
   builds the summary again, refuses on any blocker, checks that `go.mjs` started exactly this command, and pushes
   `<sha>:refs/heads/<production>` (this form also creates the branch on a first release). It never forces. A
   rejected push means the production branch has commits the integration branch lacks (a hotfix that was not
   merged back): merge it back, start again.
   `node tools/gloop/release-web.mjs --dry-run` runs every check, pushes nothing, and prints the summary
   with its blockers (also without a remote) or, when green, the command.
   The guard blocks the three acting forms (`release`, `hotfix`, `rollback`) outside `go.mjs`, and the
   settings ask for `hotfix` and `rollback`; the dry run is neither asked nor blocked. The one exception is
   `release` under the owner's standing ruling (last section): then the direct line passes without a prompt.
8. **Wait and verify.** The script prints the line:
   `node tools/gloop/prod-check.mjs --configured --expect <sha> --wait 300` (`--configured`: the address is
   `web.url`, the remote `origin`; with another `release.remote` the line names the URL and `--remote`). It passes when the live version
   endpoint shows the released commit and the read-only smoke list passes. Anything it cannot read is a failure.
9. **Record and report.** `node tools/gloop/version.mjs tag --target web --gates <scope> --base <previous
   release commit>` (the script prints it; `--base` is needed because production now points at this commit),
   then `git push origin refs/tags/<tag>`. The tag is `ship/web/<version>-<commit>`, the version from
   `web/package.json` (the seed starts at `0.1.0`); a site without a `"version"` there is tagged
   `ship/web/<date>-<commit>`. Tell the owner: commit, what changed (the summary's list), the prod-check
   result as printed (a line starting `OK (commit only):` means the commit matched but the built files were
   not compared; say that, not "verified"), and the by-hand items.

## When the release stops before step 7

No go, a blocker in the summary, an open owner step: the owner asked for a release and did not get one. If
`tools/gloop/features.mjs` exists, record that before you answer, so the next session's handoff shows it
(`release-web.mjs` prints the line when an acting form refuses on a blocker; the dry run never does), and commit `features/requests.jsonl`:

```bash
node tools/gloop/features.mjs request add --kind release-web --words "<the owner's words>" --stopped "<why, and what it waits for>"
```

After the release went out and step 8 passed, close it:
`node tools/gloop/features.mjs request close <n> --outcome done --note "released <sha>"`. A project without the
features piece has no such record: say in your answer what is still open.

## The first release is the "first deploy"

Day 0 leaves a skeleton that runs locally. That the release path works (host builds on push, the version
endpoint answers, the domain resolves, and with a backend one migration went through `prod-migrations.sh`) is
proven only by the first release. Its done-criterion is step 8 passing. Expect the open owner steps of the web
piece (hosting project, production branch on the host, domain) to surface here, and plan a quiet hour for it.

## When the post-deploy check is red

Do not roll back on your own. Report what failed (version not updated, or which smoke item), what users see
now, and the two options: fix forward (how long), or roll back (`hotfix-rollback.md`). The owner chooses.
A version that never updates usually means the host skipped or failed the build: look at the host's build log
before anything else.

## Releasing without being asked each time (off by default)

Off by default: every website release is asked. The owner switches it on with two things done by their own
hand: `release.webAutoRelease` set to `true` in `gloop.config.json`, **and** one line in `docs/decisions.md`
in exactly this form (a list marker in front is fine, nothing after it):

`YYYY-MM-DD webAutoRelease: approved`

The owner switches it off again with `YYYY-MM-DD webAutoRelease: revoked`; the most recent of these lines
decides. The date is the day of the ruling: a line dated after today, or with a date that is not in the
calendar, is refused and switches the ruling off until the owner corrects it. The installer's `set` refuses the
key, and the guard refuses an Edit or Write that changes the key or a line of `docs/decisions.md` that names
`webAutoRelease`, and the shell writes to that file that it can read. You never write either, by any route.

The trade-off, for the owner to know before switching it on: the key, the ruling line and the stamp the checks
read are files on this machine, and an agent that sets out to can write all three by routes the guard does not
read (inline code, a redirect glued to the word in front of it, a stamp file written by hand). Auto-release
therefore means trusting the agent with website releases; the boundary that still holds is branch protection
on the production branch that the agent's login cannot bypass.

From then on a website release that passes every mechanical check goes out without a prompt. You run, from the
project root, as the whole command and with nothing else on the line:

`node tools/gloop/release-web.mjs release --expect <sha>`

The guard hook lets exactly that line through and answers the harness "allow" while the key is true and the
ruling line stands; the release piece ships no ask rule for it. Both the hook and the script first compare every engine file under `tools/gloop/` with the
hashes the installer recorded in `engine.lock.json`: the ruling covers the installed scripts, so with one of
them edited the release needs a go (`gloop.mjs upgrade` puts the files back). The script runs the full
release check again, refuses on any blocker, refuses a commit other than the one named, and requires a backend
the ledger tracks. The run is logged in `ops/go-log.jsonl` as an `auto`
line that quotes the ruling. If the Consent line of the summary does not say "no go and no prompt", the
conditions are not met: ask as for any release.

Hotfix and rollback still ask, always. The key covers the website only: never the database, functions,
Workers, secrets, store uploads, paid calls or messages to users. Never put "standing rule" or similar into
`--go`: a go is the owner's yes in this session, and an automatic release has no go at all.

## Rollback

`hotfix-rollback.md`. Short form: promote the previous deployment on the host, or
`release-web.mjs rollback --expect <sha>`. Both need a go.
