# Contributing

gloop is three skills and a set of installable pieces. Most changes are a fix to one script, with a test, or a
sentence of skill text that sent an agent the wrong way.

## Run the tests

```bash
bash test.sh
```

It validates every piece and runs every self-test. It needs Node 20 or newer, git, bash and perl. It does not
need a network, a simulator or an account. It takes about five minutes.

## Where things are

| Path | What it is |
|---|---|
| `skills/gloop/SKILL.md`, `skills/gloop-feature/SKILL.md`, `skills/gloop-ship/SKILL.md` | The procedures an agent follows. Each is at most 200 lines; detail goes in `references/`. |
| `skills/gloop/scripts/gloop.mjs` | The installer: `init`, `add`, `upgrade`, `list`, `validate`, `set`. |
| `skills/gloop/assets/pieces/<piece>/` | One installable piece: `piece.json`, `files/`, `test/`. The format is in `skills/gloop/references/pieces.md`. |
| `skills/gloop/assets/pieces/core/files/tools/` | The engine every project gets: check runner, stamps, locks, the consent gate and the guard. |

## Rules for a change

- **A script change comes with a test that fails without it.** A commit that starts with `fix` touches a test.
- **A lesson becomes a check first.** If an agent did the wrong thing, look for a script or test that could
  have stopped it. Add a sentence to a skill only when no check can.
- **Skill text is tried, not just read.** Give an agent only the skill and the request, and see what it does.
  Say in the pull request which agent you tried.
- **Say what you did not run.** Nobody can run every simulator, store upload and hosted service. A pull
  request that lists what was not checked is better than one that implies everything was.
- **No private material.** No absolute local paths, addresses, account names, keys or tokens, in files or in
  test fixtures.

## The consent gate and the guard

`go.mjs` and `guard.mjs` decide whether a deploy runs. A change there needs a test for the new case and a
second test that the neighbouring allowed case still passes. Read "What the guard does not catch" in
`skills/gloop/references/pieces.md` first: the guard is a seat belt against accidents, and a change that
claims to make it a lock will be asked to show how.

To report a way around the consent gate, see [SECURITY.md](SECURITY.md).

## Adding a piece or a stack

Open an issue with the commands you run today for build, test, deploy and rollback. A piece is those commands
with gates and a consent check around them, plus a test that runs without the real service.

## Releases

The version is in `.claude-plugin/plugin.json` and the other plugin manifests, and each piece has its own
version in `piece.json`. A piece version changes when its installed files change, so `gloop.mjs upgrade` can
tell a project what moved.
