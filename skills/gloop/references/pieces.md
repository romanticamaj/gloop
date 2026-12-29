# Pieces, the installer and the core contracts

How gloop is put together, as it works today: the piece format, the installer, what the core piece installs
and promises, the consent gate and the guard with their limits, and how to write a piece. Paths under
`tools/gloop/` are in the project; the sources are under `assets/pieces/core/files/tools/` in this skill.

## Piece layout and `piece.json`

```
assets/pieces/<piece>/
  piece.json
  files/…      what is copied into the project
  test/…       self-tests, run inside the skills repo: node --test assets/pieces/<piece>/test/*.test.mjs
```

| Key | Required | Meaning |
|---|---|---|
| `name` | yes | Equals the folder name. Lowercase, digits, `-`. |
| `version` | yes | `MAJOR.MINOR.PATCH`. `upgrade` acts only when this is higher than the installed one. |
| `summary`, `trigger` | yes | One line each. The trigger is the observable event that calls for the piece. |
| `requires` | no | Piece names installed first. |
| `platform` | no | `any` (default) or `macos`. `add` refuses a macOS piece elsewhere unless `--force`. |
| `files` | yes | `[{from, to, kind}]`. `from` is a file or a directory inside the piece; `to` is a path inside the project and may contain placeholders for seeds. `kind` is `engine` or `seed`. A `to` that leaves the project (absolute, or through `..`, also after placeholders are filled) is refused. |
| `gates` | no | `{gates, paths, always}`, merged into `gates.json`: a gate name that exists is kept as the project has it; a path rule with an existing `match` gains the missing gates; `always` is a union. |
| `config` | no | Defaults merged into `gloop.config.json`. Existing keys win; objects merge key by key. |
| `defaults` | no | `{key: {value, placeholder?}}` for top-level config keys the owner may not have chosen yet. When the key is not set, `add` writes `value` (placeholders such as `{{APP_SLUG_COMPACT}}` allowed) and, with `placeholder: true`, marks it in `config.placeholders`. A key with a default never stops `add`. See "Changing a config value later". |
| `local` | no | `{keys, allocate}`: what the piece needs in `gloop.local.json`. A key is a name, or `{key, shape, optional?, why?, step?, probe?}`. Shapes: `string`, `host` (a bare name or address: no scheme, user, port or slash), `port` (a whole number, 1024 to 65535), `path` (absolute or `~/`), `list` (array of strings), `endpoint` (`scheme://…`). `why` and `step` (an owner-step id) are printed by doctor when the key is missing or misshapen; `probe: {portKey}` lets `doctor --probe` try a TCP connection to that host on the port held in another key. `allocate` is `{key: {type, name?}}` with types `port` (20000 to 29999), `simulator`, `avd`, `emulator-port` (even, 5554 to 5682); `name` may use `{{APP_NAME}}` and `{{APP_SLUG}}`. |
| `tools` | no | `[{name, check, why, optional?, platform?, verified?, npx?, install?}]`: the command-line tools the piece needs. doctor reports each as present, missing (red unless `optional`) or of another version than `verified`. `check` is the program and one of `--version`, `-version`, `version`, `-v`, `-V`, `--help`, with nothing in between, or one of a short fixed list (`xcrun simctl help`, `xcode-select -p`, `docker context ls`, `docker compose version`, …). It runs without a shell, from an empty directory. `npx: true` means the tool may live in `node_modules`. |
| `readOnly` | no | `["<script> <first words>"]`: forms of this piece's own engine scripts that only read, for example `"testdb.sh status"`. Only these, and core's, are accepted as an owner step's `verify` command. The script must be an engine file this piece installs under `tools/gloop/`. |
| `permissions` | no | `{allow, ask, deny}` rules for `.claude/settings.json`, for example `Bash(fastlane *)`. List the `npx` form as a second rule. Every `ask` rule is also read by the guard, as words. |
| `guard` | no | `{rules, hosts, providers, connectorTools, connectorReads}`: extra entries for the guard's list. A rule is `{tool, sub?, needFlag?, anyFlag?, notFlag?, anyWord?, unless?}` or `{script, sub?}` (an engine script by name, however it is started); a host is a name whose write requests (`curl -X POST …`) are guarded; a provider is a word in a connector server's name whose tools may only read; `connectorTools` is `{"<word in a server's name>": ["<tool name or pattern with *>", …]}` for servers where only the named tools are blocked (a code host); `connectorReads` is a list of tool names (or patterns with `*`) that only read although their first word is not a read verb (`query_logs`). See "Guard". |
| `settings` | no | Any other settings merged into `.claude/settings.json` (existing keys win, arrays gain missing entries). |
| `agentFiles` | no | `{"<file>": {…}}`: JSON merged the same way into the settings file of another coding agent. The files allowed are `.codex/hooks.json` and `.gemini/settings.json`. The core piece uses it to wire the guard hook for Codex and Gemini CLI. |
| `gitignore` | no | Lines appended to `.gitignore` when missing. |
| `agentsMd` | no | A file of at most 15 lines, placed between `<!-- piece:<name> -->` markers inside the pieces block of `AGENTS.md`. Every bullet line ends with `[enforced: <path>]` or `[unenforced YYYY-MM-DD]` (`{{TODAY}}` is allowed). |
| `ownerSteps` | no | `[{id, text, why, leadTime, irreversible, verify}]`. `verify` is one command from the read-only list ("Verify commands") or `null`; `validate` and `add` reject anything else. Added to `docs/setup.md` once. |
| `after` | no | Commands printed after install that prove the piece works. |

**Engine files** are owned by gloop: replaced by `upgrade`, never edited in the project, hash recorded in
`tools/gloop/engine.lock.json`, checked by the `meta` gate. Files that cannot carry a comment (JSON, binary)
must be seeds. **Seed files** are copied once and then belong to the project. An existing file is never
overwritten, by `add` or by `upgrade`.

**Placeholders** are `{{UPPER_SNAKE}}`. Built in: `APP_NAME`, `APP_SLUG`, `APP_SLUG_COMPACT` (the slug without
dashes), `SURFACES`, `TODAY`, `INTEGRATION_BRANCH`, `PRODUCTION_BRANCH`. Any other name is looked up as
camelCase in `gloop.config.json`, then `gloop.local.json` (`{{BUNDLE_ID}}` is `bundleId`). They are
replaced in seed contents, in seed file and directory names, and in `permissions`, `settings`, `ownerSteps`,
`after` and the `agentsMd` text. A value that is not set and has no `defaults` entry stops `add` before
anything is written and prints the `--set key=value` to use. Text such as `${{ secrets.X }}` or `{{.Names}}` is
not a placeholder and is left alone. Binary files are copied unchanged.

**Values are checked before they are written anywhere.** They end up in paths, shell scripts, YAML, Gradle and
Ruby files, so: the slug is lowercase letters, digits and `-` (at most 63, starting with a letter) and is
fixed at `init`; the name is letters, digits, spaces and `. _ -`; `bundleId` and `androidPackage` are
reverse-DNS identifiers; branch names pass `git check-ref-format`; every other value is at most 200 characters
without quotes, `$`, backticks, backslashes, `< > | ; & { }` or line breaks. A `--set` key is letters and
digits with dots between levels; `slug`, `pieces`, `placeholders` and `__proto__`-style keys are refused. The
same checks run on a `gloop.config.json` that came with a clone.

## Installer

Run from the project root: `node <skill>/scripts/gloop.mjs <command>`. Exit 0 done, 1 refused, 2 usage error
or invalid piece or value. It never commits, pushes or uses the network.

| Command | What it does |
|---|---|
| `init --name <Name> --slug <slug> [--surfaces ios,android,web,backend] [--set key=value …] [--force]` | Refuses a non-empty directory unless `--force` (existing files are kept). Runs `git init -b dev` when there is no repository. Writes `gloop.config.json`, installs `core`, creates the untracked `gloop.local.json`. |
| `add <piece> [--set key=value …] [--force]` | Installs `requires` first, copies files, merges gates, config, permissions, settings, `.gitignore`, the AGENTS.md snippet and owner steps, records `pieces.<name>`, prints `after` and the local keys still missing. Running it again changes nothing. |
| `set <key>=<value> […]` | Changes a config value after install and replaces the old value in the files that were written from it. See below. |
| `set --local <key>=<value> […]` | Writes a machine fact into `gloop.local.json`: declared local keys only, in their shape. See below. |
| `upgrade [--dry-run]` | For each installed piece with a higher version in the skill: replaces engine files, deletes engine files the piece dropped, installs new files, merges the rest. Refuses a piece when one of its engine files was edited in the project and prints the diff. Never touches a seed file; when a seed's template changed it prints the diff to merge by hand. It deletes a path only when it is inside the project and the file carries that piece's `gloop-engine` header, whatever `engine.lock.json` says. |
| `list` | Every piece with version, installed state, summary, trigger. |
| `validate [<piece>]` | Checks `piece.json` against this format and prints each problem with its key. |
| `doctor [flags]` | Runs the project's `tools/gloop/doctor.mjs`, or the core copy before `init`. |

`GLOOP_PIECES_DIR` points the installer at another pieces folder (the tests use it). When it is set, every
run says so on stderr.

The order on day 0: `init`, the first local commit, `add features` and the surfaces, then
`node tools/gloop/doctor.mjs --allocate`. Doctor comes after the pieces because they declare what it checks
and allocates; with nothing to allocate it says so and exits 0.

### Changing a config value later

- **A value the owner had not chosen yet** (bundle id, package name, site address): the piece's `defaults`
  wrote a placeholder and marked it. `node tools/gloop/conf.mjs final <key>` exits 1 while the mark is
  there; owner steps use that as their `verify`, and release scripts refuse a placeholder. When the owner has
  chosen: `gloop.mjs set bundleId=com.acme.app`. It validates the value, writes the config, removes the
  mark, and replaces the old value (whole value only) in the seed files whose template used that placeholder,
  in `AGENTS.md`, `docs/setup.md` and `.claude/settings.json`, printing each file and a warning for a file
  where the old value was not found. Then run `node tools/gloop/check.mjs --all` and commit.
- **A nested or new key** (`set web.url=https://…`): written to the config; engine scripts read the config at
  run time, so they follow at once.
- **A machine fact** (the Docker context the owner named, where a credential file is, a port):
  `gloop.mjs set --local dockerContext=<name>` writes it into the untracked `gloop.local.json`. Only a
  key that a piece declares under `local.keys` or `local.allocate` is accepted, in its declared shape (a
  `port` as a number, a `list` as items separated by commas), and the value is never printed. A key of a piece
  that is not installed yet is accepted and kept, so a day-0 answer has a place. `dockerHost` is refused: the
  guard reads it as policy (a database at that address counts as local), so the owner edits the file by hand.
  Then `node tools/gloop/doctor.mjs` checks the file.
- **`name`, `surfaces`**: `set` refuses these. They are in file names, device names and rendered rules; change
  them by hand with `git grep`.
- **Policy keys**: `branches.*` (after `init`), `guard.*`, `release.webAutoRelease`, `release.closedTracks`.
  The installer does not set them (`set` exits 1, `--set` exits 2) and the guard refuses an Edit or Write that
  changes them: the owner edits `gloop.config.json` by hand. A write by a route the guard does not read
  (inline code, for one) is not stopped; see "What the guard does not catch". They decide which branch is
  production, which hosts and connectors are exempt, whether a release may run unasked and which store tracks
  count as closed.
- **The slug** cannot change: it is in paths, lock names, container names and labels.
- **A value in a file path** (a package name that became a directory): `set` refuses and names the path; move
  the files by hand first.

## Project files the core piece creates

| Path | Kind | Purpose |
|---|---|---|
| `gloop.config.json` | tracked | name, slug, surfaces, public ids, `branches`, `pieces`, `placeholders`, per-piece defaults. No machine facts (meta-test). |
| `gloop.local.json` | untracked | Machine facts. Missing keys are `null`. Lives in the main checkout; worktrees get a link. Every installer run also writes `gloopSkill`: the folder of this skill on this machine, so `<skill>` in a printed command is `node tools/gloop/conf.mjs get --local gloopSkill`. |
| `gates.json` | tracked, project-owned | The only place gate commands live. |
| `tools/gloop/*` | engine | Scripts below, `test/meta.test.mjs`, plus the data files `engine.lock.json` and `guarded.json`. |
| `AGENTS.md`, `docs/setup.md`, `docs/decisions.md`, `docs/agent-rules.md`, `docs/agents.md`, `ops/README.md`, `.gitattributes` | seed | `docs/agents.md` says what differs between coding agents. |
| `CLAUDE.md`, `GEMINI.md` | seed | One line each that imports `AGENTS.md`, so every agent reads the same rules. An existing file is left alone; the `meta` gate then asks for the import line. |
| `.claude/settings.json`, `.gitignore` | merged | ask rules (the first is `Bash(node tools/gloop/go.mjs --go *)`), deny rules for credential files, the guard hook for Bash and the file-editing tools, and a second hook entry (`mcp__.*`) for connector tools. |
| `.codex/hooks.json`, `.gemini/settings.json` | merged | The same guard for Codex (`PreToolUse`) and Gemini CLI (`BeforeTool`), through `tools/gloop/agent-hook.mjs`, which translates each agent's hook call for `guard.mjs`. |
| `.gloop/` | untracked | `stamps/`, `logs/`, `hangs.log`, `worktrees/`, `go-tickets/` (written by the guard hook only), `runs/` (features piece). |

## Contracts as implemented

All scripts reject unknown flags with exit 2. A gate or script that cannot find a tool or a value is red.

### `gates.json`

```json
{
  "gates": {
    "meta":    {"cmd": "node --test --test-reporter=spec tools/gloop/test/*.test.mjs", "level": "fast"},
    "ios-ui":  {"cmd": "bash apps/ios/scripts/ui-test.sh phone", "level": "device",
                "locks": ["sim-phone", "machine-heavy-build"], "platform": "macos",
                "stallSec": 900, "maxSec": 5400, "lockWaitSec": 7200, "onHang": "bash apps/ios/scripts/sim.sh reboot"}
  },
  "paths": [{"match": "apps/ios/**", "gates": ["ios-ui"]}, {"match": "docs/**", "gates": []}],
  "always": ["meta", "commits"],
  "unknown": "all"
}
```

- `level` is one of `fast`, `heavy`, `device`, cheapest first. `fast`: seconds to a few minutes, nothing heavy.
  `heavy`: slow or holding a heavy-build lock, but no simulator or emulator (a headless browser run, a
  container). `device`: needs a simulator or emulator. `check.mjs --level <x>` runs the gates up to and
  including `<x>`; fast gates run first and a red one stops the others. CI takes the `fast` gates only.
- `match` globs: `**` crosses directories, `*` and `?` do not. Every rule that matches a path contributes its
  gates. A changed path no rule matches selects every gate.
- `cmd` runs as `bash -c` from the checkout root with `GLOOP_ROOT` and `GLOOP_GATE` set. A command that
  pipes its output is rejected (the pipe hides the exit code); put pipelines in a script with `pipefail`.
- List device locks before `machine-heavy-build`.
- `"when": "<command>"` is a probe for a gate that tests on something that may not be there (the real phone
  of `ios-ui-device` / `android-ui-device`). It runs first and must answer in seconds: exit 0, the gate
  runs; exit 1, the gate is `absent` with the probe's last line as the reason (not red, not green, not
  stamped); any other exit is a broken probe and red. `stamp.mjs verify` needs such a gate green only when
  `--need` names it. A red run is remembered for the tree (and for one that differs by gate-free paths), so
  it blocks until the gate is green again; release and feature checks pass such gates as `--when-ran`.
- `"last": true` marks a gate that judges what the other gates did (the `spec` piece's `spec-results`). It
  runs after every other gate of the run, whatever its level and its place in the file, and only when all of
  them are green; otherwise it is `not-run`. Its stamp entry lists the gate runs of that one run (`judged`),
  and `stamp.mjs verify` counts it only for those: a gate that went green in another run, or again after the
  last gate ran, is `notJudged` until one check runs every needed gate (verify prints the command).

### `check.mjs`

`node tools/gloop/check.mjs [--changed [--base <ref>]] [--all] [--gate <name>…] [--level fast|heavy|device|all] [--plan] [--json]`

- `--changed` compares the files on disk (committed, staged, unstaged, untracked) with the commit where this
  branch left `--base <ref>` (the merge base of `HEAD` and `<ref>`), or, without `--base`, where it left the
  integration branch. So a branch that is behind gets gates for its own change only, not for files the other
  branch changed since. With no integration branch it runs every gate.
- Each gate runs as `with-locks.sh <locks> -- watch.sh … -- bash -c <cmd>`; output goes to
  `.gloop/logs/<gate>.log`, and the last 30 lines are printed when it is red.
- Result per gate: `green`, `red`, `hang` (exit 124), `busy` (exit 75), `skipped` (platform), `not-run`.
- `.gloop/logs/run.json` describes the run in progress: `{tree, startedAt, basis, level, gates: {name:
  {status, level, log, startedAt, endedAt}}}`, rewritten when a gate starts and when it ends. Every gate gets
  its path in `GLOOP_RUN`. A last gate reads it to find the logs of the gates that ran before it.
- Exit 0 green and stamped, 1 red, 2 usage or `gates.json` error, 4 files changed during the run. Exit 4
  prints the files that changed (`changedDuringRun` in `--json`). The usual cause is build output in a
  directory git does not ignore: list such paths under your piece's `gitignore` key.
- Stamp `.gloop/stamps/<tree>.json`: `{tree, head, gates: {name: {ok, seconds, at, hangs?}}, level}`. Runs on
  the same tree add their gates to the same stamp.

### `stamp.mjs`

`node tools/gloop/stamp.mjs verify [--ref <rev>] [--need <gate>… | --plan-base <ref>] [--json]` and
`stamp.mjs tree [--ref <rev>]`. `--need` takes gate names separated by spaces or commas (`--need meta,commits`). Without `--need` or `--plan-base` every gate in `gates.json` is needed.
`--plan-base` needs the gates the change since `<ref>` selects (measured from the merge base, as
`check.mjs --changed --base` does), on every platform. Exit 0 covered, 1 not covered.

### Locks and watchdog

- `bash tools/gloop/with-locks.sh [--wait <s>] [--poll <s>] <lock>… -- <cmd>`. Lock directories live in
  `GLOOP_LOCK_DIR` (default `~/.gloop/locks`, created with mode 0700; a lock directory that is a symlink,
  belongs to another user or can be written by others is refused): `machine-<name>.lock` for every project of
  this user, otherwise `<slug>--<name>.lock`. All or nothing; exit 75 when still busy after `--wait`; a lock is reclaimed only when
  its owner pid and its command's process group are both gone; a lock without an owner file is never touched;
  nested calls reuse held locks; exit 130 when interrupted. `--path <lock>` prints the directory.
- `bash tools/gloop/watch.sh --name <n> --log <file> [--append] [--stall <s>] [--max <s>] [--retries <n>] [--on-hang <cmd>] -- <cmd>`.
  Exit is the command's own code, or 124 when it is still stuck after the retry. Hangs are appended to
  `.gloop/hangs.log`; `watch.sh --report` summarises them.
- `bash tools/gloop/sweep-stale.sh [--kill]` lists or stops this repo's orphaned or idle test processes. A
  process that runs under a live `with-locks.sh` or `watch.sh` is left to that gate's own watchdog.

### Consent gate

`node tools/gloop/go.mjs --go "<the owner's words>" --what "<action>" [--cwd <dir>] [--rollout ops/rollouts/<file>] -- <cmd…>`

- **The consent is a permission prompt, and it exists under one condition:** the go line is itself the command
  of a Bash tool call, in a session where prompts are on. Then two things ask the owner, who sees the whole
  command: the guard hook answers the call with `permissionDecision: "ask"`, and `.claude/settings.json` has
  the ask rule `Bash(node tools/gloop/go.mjs --go *)`. That is why `--go` is the first argument and why the
  line must start with exactly `node tools/gloop/go.mjs --go `, from the project root. The `--go` text is
  the record of what the owner said, written by the agent; it is not the consent.
- **A go line that was never the command of a tool call does not run.** A go line inside a script file, a gate or an `npm run` target is
  not a tool call: no hook and no prompt ever sees it. So the hook leaves a one-use ticket under
  `.gloop/go-tickets/` for each go line it accepts (named by a hash of the arguments, valid 2 minutes), and
  `go.mjs --go` takes it. Without a ticket it exits 3 with "go.mjs --go must be the command itself, not a line
  inside a script". The arguments must be literal: a variable, a substitution or a wildcard gives go.mjs other
  arguments than the hook read, and no ticket. A person who types the line in a terminal needs no ticket.
  A ticket is only for the tool call it was written for: every hook call first removes whatever tickets are
  left, so the ticket of a prompt the owner denied is gone once the next tool call in the project reaches the
  hook. A ticket says that the hook was shown the go line, not that the owner answered the prompt: until that
  next tool call, a process started earlier that waits for the ticket can take it and run the line while the
  prompt is still open. The cost of clearing: when another
  tool call in the same project (a parallel agent's) comes between the prompt and the run, the go is refused
  and the line is run again. `go.mjs` also reads the command line of the process that started it: a shell
  whose own command line or script is something else (`bash release.sh`) is refused whatever tickets exist.
  A parent that is not a shell has no such line, and where `ps` cannot be read the check is skipped with a
  note; the ticket check is never skipped.
- **Where nobody answers a prompt, the hook refuses the go**: when the hook input says `permission_mode` is
  `bypassPermissions` or `dontAsk`.
- What this rests on, from the Claude Code documentation (hooks reference and permission modes, read 2026-12):
  - hook input: "`permission_mode` | Current permission mode: `"default"`, `"plan"`, `"acceptEdits"`, `"auto"`,
    `"dontAsk"`, or `"bypassPermissions"`."
  - PreToolUse output: "`"ask"` prompts the user to confirm." and "Deny and ask rules are still evaluated
    regardless of what the hook returns".
  - auto mode: "a PreToolUse hook's `"ask"` normally sends the tool call to the permission prompt".
  - `dontAsk`: "Claude Code denies calls matching your explicit ask rules."
  - `bypassPermissions`: the permission-modes page counts a call matching an explicit ask rule among the
    actions no mode approves by itself ("In `bypassPermissions` mode, each of the actions no mode auto-approves
    ends in a prompt or a denial by default"). The documentation does **not** say what a hook's `"ask"` does
    in that mode. The hook relies on neither: it blocks the go there.
  - Not observed in a live session by this skill's tests: they feed the hook its documented input and read its
    output. The owner step `consent-prompts` has no verify command: a command can show that the ask rule is
    in the settings, not that a prompt appears, so the owner confirms it after seeing one.
- Without `--go` it prints what would run and exits 3; nothing runs, nothing is logged, nobody is asked.
- **One go, one command line.** The command is one program with plain arguments. `sh -c`, `bash -lc`, `eval`,
  inline code (`node -e`, `python -c`), `xargs`, `find -exec`, a command line over `ssh` and `bash <file>` for
  a file outside `tools/gloop/` are refused (exit 2). Use `--cwd <dir>` (inside the project) in place of
  `cd <dir> && …`. `--rollout` names an existing file under `ops/rollouts/`. A project script started directly
  (`./scripts/all.sh`, `node scripts/all.mjs`, `npm run x`, `make x`) is one program and is let through: then
  one go covers everything that script does, and the prompt shows only its name. The owner reads the script
  before answering.
- With `--go` it appends a **start entry** `{id, at, pid, what, go, cmd, sums}` to `ops/go-log.jsonl`, runs
  the command with `GLOOP_GO_ID=<id>` and `GLOOP_GO_KEY=<key>` (inherited values are replaced), then
  appends the **result entry** with the same id and `exit` (the exit code, 127 when the command could not
  start, or `"signal <NAME>"`). A start entry with no result entry is a run that was killed.
- **What the log holds.** The program, its subcommand words, plain arguments (names, paths, branch names,
  commit ids) and the values of a short list of harmless flags. Every other value is `***`: the value of any
  other flag, `NAME=value`, anything with a space or that looks like a token, a short flag with its value
  attached (`-p***`), any URL with something in front of the host. `sums` are hashes of the real command line
  keyed with the run's key, which is handed to the command and never written down, so the log cannot be used
  to test a guess for a `***`. `--go` and `--what` are free text: tokens, `password: value` pairs, URL user
  names, e-mail addresses and phone-like numbers are removed and the text is cut at 200 characters, but a
  sentence such as "the password is …" is logged as written. The log is committed: no secret and no personal
  detail goes into the go text.
- **A secret value on the command line is refused** (exit 2, before anything runs), in the forms the script
  can recognise: `NAME=value` on a secret-setting command or with a secret-like name, `--body`/`-b`/`--value`,
  a value after `--token`-style flags, a credential header, `-u user:pass`, a URL with a user name or password
  (a bare ssh user is let through and not logged), a `key:value` lane argument named like a secret, a token
  prefix (`ghp_`, `sk-`, `glpat-`, `eyJ`, …) anywhere in an argument, `Bearer`/`Basic` values. Give the name
  only and pass the value with `< <a file the owner names>` at the end of the go line, or through the tool's
  env-file form. It cannot recognise every form.
- **A script that acts outward checks its own go.** Being listed in the guard is not enough, because the
  guard reads command lines and can be passed by. A script that deploys, uploads, migrates a real database or
  installs something lasting starts with one call and exits 3 when it fails:
  - Node: `import { verifyGo } from "./lib.mjs"; const go = verifyGo(root, { script: "store.mjs", args: process.argv.slice(2) }); if (!go.ok) { …print go.why…; process.exit(3); }`
  - bash: `node "$(dirname "${0}")/verify-go.mjs" "$(basename "${0}")" "${@}" || exit 3`
  It passes only when `GLOOP_GO_ID` names the last entry of `ops/go-log.jsonl`, that entry is still open and
  has a go text, its `sums` match this script and exactly these arguments under `GLOOP_GO_KEY`, and the
  `go.mjs` process the entry names is still running as a parent of the script. So a go given for one command
  line does not cover another, a finished go covers nothing, and an entry left open by a killed `go.mjs`
  cannot be used again.
- **Under a go, a production push that `go.mjs` and the guard can read is refused; the release script is the
  checked way to move that branch.** A project script run under a go can still push the branch itself, and
  nothing on this machine reads that; branch protection is what stops it. Once
  `tools/gloop/release-web.mjs` (release piece) is installed, `go.mjs` and the guard refuse a command they
  can read as moving a production branch: `git push` with such a refspec, `--all` or `--mirror`, `git send-pack`,
  a `git -c remote.<name>.push=…` setting, and a `gh api` write on `git/refs/heads/<production>`,
  `branches/<production>` or `merges`. The release script checks the stamp, the ledger and the commit, and
  needs a go like everything else, with one exception the owner controls: `release.webAutoRelease`. It is off
  by default. The owner switches it on by editing the key by hand and writing one line in `docs/decisions.md`,
  exactly `YYYY-MM-DD webAutoRelease: approved` (`… revoked` switches it off; the most recent line decides).
  The date must be a real calendar date and not after today: a ruling line dated ahead, or with a date that
  does not exist, is refused and switches the ruling off until the owner corrects it.
  The guard refuses an Edit or Write that adds, changes or removes a line naming `webAutoRelease` there, and
  the shell writes to that file that it can read (a redirect, `tee`, `sed -i`, `cp`, `mv`, `rm`, `dd of=`),
  with the message "use the Edit or Write tool for this file". It does not read inline code, `git apply` or
  `patch`. From then on a website release that passes
  every mechanical check goes out without a prompt: the guard reads the key and the ruling line at hook time,
  lets the exact line
  `node tools/gloop/release-web.mjs release --expect <sha>` through and answers the harness `allow`. That line
  has to stand alone, because it runs with nobody asked: it is the whole command, from the project root, with
  nothing before or after it, no wrapper, no assignment in front (`GIT_DIR=…`), nothing exported earlier
  (`export NODE_OPTIONS=…; …`), no redirection, and not inside a substitution or another shell. Otherwise it
  is blocked and needs a go; the release piece ships no ask rule for that form, because an ask
  rule wins over a hook's answer. An automatic release runs with nobody asked, so the hook and the script both first compare
  every engine file under `tools/gloop/` with the sha256 the installer recorded in `engine.lock.json` (a
  protected file); with any of them edited, missing or unlisted the line is blocked, the file is named, and the
  release needs a go. The script still runs every check, and logs the run as an `auto` entry that quotes the
  ruling. With the key false or absent, or without a standing ruling line, that line is blocked with the go
  spelling to use. The trade-off: the key, the ruling line and the stamp the checks read are files on this
  machine, and an agent that sets out to can write all three by routes the guard does not read. Switching
  auto-release on therefore means trusting the agent with website releases; what still holds then is branch
  protection on the production branch that the agent's login cannot bypass. `hotfix`
  and `rollback` always need a go; `--dry-run` is always free. Not read: `gh pr merge` (the base branch is on the remote), and
  a store lane run as `fastlane …` in place of `store.mjs`. Those are the owner's to notice in the prompt.
- **Forgery is not stopped.** The ticket folder, the log and the two variables are files and names on this
  machine. An agent that writes a ticket or a log entry by hand, with a process of its own as the parent, gets
  through; the hook blocks the plain ways of writing there, not every way. A real ticket can be taken too: it
  shows that the hook asked, not that the owner answered, and a process started before the prompt can run the
  line with it. This design stops mistakes and
  makes a deliberate bypass something that has to be done on purpose and is visible in the transcript.
- Subagents never run `go.mjs`; `docs/agent-rules.md` tells them to return `blocked`.

### Guard

`tools/gloop/guard.mjs` is a PreToolUse hook for Bash, the file-editing tools and connector tools
(`mcp__…`). It is a seat belt against accidents: it stops a deploy, upload, secret change or production push
typed directly, and says how to run it through `go.mjs`. Try a line by hand with
`node tools/gloop/guard.mjs --check "<command>"` (exit 0 passes, 2 blocks; it writes no ticket). The hook
lets that try-it line itself through only in this exact form: `node`, the guard's path, then `--check`, with no
wrapper, no assignment in front, no `NODE_OPTIONS` set earlier on the line and no redirection to a file
(`2>&1` and a pipe are fine). Any other spelling is read like every other command.

How it reads a command line:

1. Continuation lines are joined, and comments and here-document bodies are taken out (a body fed to a shell is
   read as a command line of its own; an unquoted body's `$( … )` is read too).
2. The line is split on `;`, `&&`, `||`, `|`, `&` and newlines; `$( … )`, backticks and `<( … )` are read first,
   with quotes and escapes inside them read as the shell reads them. One that is never closed is unreadable.
   A backtick substitution ends at its own closing backtick, and one level of escaping is taken off its text,
   so nested ones written `` \` … \` `` are read level by level.
   `$(( … ))` is left alone as arithmetic only when it is proven arithmetic (the parenthesis that closes the
   first one stands right after the one that closes the second); `$((cmd) )` is a substitution that starts
   with a subshell, and is read.
3. Per part: shell keywords, grouping, `NAME=value` and wrappers with their options are dropped (`env` also
   with `-S`, `sudo`, `timeout`, `nice`, `nohup`, `xargs`, `command`, `exec`, `npx`, `bunx`, `pnpm dlx`,
   `bundle exec`, `mise exec`, …), and the program is reduced to its base name without `@version`.
4. Program and subcommand words are compared with the list. A word after a flag may be that flag's value or a
   subcommand word; the guard knows the common value flags of the listed tools and otherwise tries both
   readings, so `supabase db --flag x push` is `db push`, and an ambiguous line counts as guarded. The list:
   the built-in rules in `guard.mjs` (fastlane except its listing commands, `gh pr merge`, `gh api` when the
   request changes something, `gh workflow run`, `gh secret set`, vercel except its read-only subcommands,
   supabase and wrangler deploys, pushes, secrets and remote database commands, Gradle `publish*` tasks, …),
   every installed piece's `permissions.ask` rules read as words, and the pieces' `guard.rules`. Rule fields:
   `tool` with `sub`, `needFlag`, `anyFlag`, `notFlag` (the rule is off when that switch is really on: the bare
   flag, `=true` or `=1`, the last mention deciding; `--dry-run=false`, `--no-dry-run` or a later repeat that
   switches it off leaves the command guarded),
   `anyWord` (a word anywhere, for Gradle tasks), `unless` (guarded except these read-only forms); or
   `script` with `sub`. Where the built-in list has a rule for the same tool and subcommand, it is used in
   place of the piece's ask rule, because it carries the exceptions. The merged list is
   `tools/gloop/guarded.json`; when that file is missing or broken the built-in rules still apply.
5. Also blocked: `curl`/`wget` write requests to a listed host (read as those tools read their arguments),
   a database client pointed at a host that is not local (by flag, URL, connection string, service name, or
   `PGHOST`-style variables on the line; `dockerHost` from `gloop.local.json` counts as local once it is
   set), reading a credential file (`.env`, `*.p8`, `*.p12`, `*.pem`, keystores, service-account JSON), and
   `GLOOP_GO_ID=` or `GLOOP_GO_KEY=` set by hand.
6. `git push` is read from its own arguments: a refspec whose destination is a production branch, `--all`,
   `--mirror`, `:`, an empty, wildcard, braced or variable destination, no refspec while the current branch or
   its upstream is production, `push.default=matching`, a `remote.<name>.push` setting. Without a refspec, a
   checkout of production or a change to it earlier on the same line counts, unless another branch was checked
   out since. Refspecs that are written out are read as they are, so pushing a named hotfix branch after a
   checkout of production passes. Production is `branches.production`, plus `main` and `master` unless one of
   them is the integration branch.
7. A consented command is recognised in one spelling only (see "Consent gate"); every other spelling of
   `go.mjs --go` is blocked with a message that shows the accepted form. For the accepted spelling the hook
   answers `ask`, writes the ticket, and refuses in `bypassPermissions` and `dontAsk` mode. The command behind
   the go is checked as described under "Consent gate".
8. The files the gate depends on are not written, and a folder that holds one is not removed, moved, replaced or
   locked (`rm -rf tools/gloop`, `mv .claude …`, `chmod -R … tools`): `tools/gloop/{guard.mjs,
   guarded.json, go.mjs, lib.mjs, verify-go.mjs, agent-hook.mjs, engine.lock.json}`, `.claude/settings.json`,
   `.claude/settings.local.json`, `.codex/hooks.json`, `.gemini/settings.json`, and
   everything under `.gloop/go-tickets/`. In `gloop.config.json` and `gloop.local.json` an edit may
   change anything except the keys the gate reads as policy: `branches`, `guard`, `slug`,
   `release.webAutoRelease`, `release.closedTracks`, and `dockerHost`. The owner changes those by hand; the
   installer's `set` refuses them too. Files are compared by identity, so another spelling of the path, a
   symlink or other letter case is the same file. A redirection is checked on every part of the line, before
   anything else is decided about that part, because the shell opens the file whatever the program is:
   `cd docs > tools/gloop/guard.mjs` is blocked like `echo x > tools/gloop/guard.mjs`.
9. Connector tools: for a tool named `mcp__<server>__<tool>` whose server name contains a hosting provider's
   word (`supabase`, `vercel`, `cloudflare`, `firebase`, `netlify`, plus `providers` in `guarded.json` and
   `guard.providers` in the config), reading passes and everything else is blocked with "use the CLI through
   go.mjs so it is checked and logged". A read is a name whose first word is `get`, `list`, `search`, `read`,
   `count`, `aggregate`, `describe` or `fetch` (after the provider's own word, `web`, `docs` or
   `developerknowledge` as a namespace, nothing else), and that holds none of the words execute, run, delete,
   update, create, set, put, apply, deploy, merge, reset, restore, pause, promote, rollback, write, send; plus
   signing in. `query` is not a read verb: for a database it runs SQL. A few names read although their first
   word is not a read verb, and pass by name: `generate_typescript_types`, `query_logs`,
   `query_observability_metrics`, `developerknowledge_answer_query` (`connectorReads` in `guarded.json`, which
   pieces declare as `guard.connectorReads`, and `guard.connectorReads` in the config add more). A code host is
   handled the other way round, because nearly all of its connector is ordinary work: for a server whose name
   contains `github`, only the tools that merge, write to a branch directly, change what protects one or start
   a workflow run are blocked (`merge_*`, `push_files`, `create_or_update_file`, `delete_file`, `*_ref`,
   `*branch_protection*`, `*ruleset*`, `run_workflow`, `actions_run_trigger`, `trigger_workflow*`,
   `dispatch_workflow*`, `*workflow_dispatch*`, `*repository_dispatch*`, …), the last group to match
   `gh workflow run` on the command line; issues, pull requests, reviews and reads pass. The lists are
   `connectorTools` in `guarded.json` (pieces declare `guard.connectorTools`) and `guard.connectorTools` in the
   config. Other servers' tools are not looked at.
10. What it cannot read is blocked only when the text also names a guarded program as a word of its own, a
    push or a listed host: a variable as the program, inline code that can start a program, a script file or
    task it does not open, a program it does not know, more nesting or wrappers than it follows, a line that
    ends inside an open quote, and a line with an unquoted `$'` (the guard does not decode `$'…'`, where `\'`
    is an apostrophe, so what follows may be read as quoted; for this case a file the gate depends on counts as
    named too). Otherwise such a command passes, so ordinary work is not stopped: `echo $'a\tb'` passes,
    `echo $'it\'s' ; wrangler deploy` does not. Inline code that only quotes a tool name in a string passes.
    One case is blocked without that condition, because the guarded tool is itself on the line: git, or a tool
    that has rules, with a word that is not literal where its subcommand is read (a variable, a substitution, a
    glob, a brace expansion, the xargs mark), or with the subcommand supplied by xargs: `supabase $SUB push`,
    `git $verb origin main`, `echo db push | xargs supabase`. No rule can be matched against such a line, and
    "a known tool, no matching rule" would otherwise pass it. A literal subcommand is read as before
    (`git push origin "$BRANCH"` is the refspec rule's).

**What the guard does not catch.** The guard reads shell text with its own small reader, not a shell, so
unusual quoting or expansion can always be found that it reads differently from the shell. It is built to stop
the spellings people and agents actually type, and it blocks what it cannot read only when the line names
something guarded. It reads one command line and nothing else:

- a script file, `npm run <x>`, `make <x>` or a gate that deploys, when its command line names nothing guarded;
- a project script run under one go: everything inside it runs, and the prompt shows only the script's name.
  That script can itself push the production branch, without the release check;
- a go line run while its prompt is still open: a ticket means the go line was shown to the hook, not that the
  prompt was answered, so a process started earlier that waits for the ticket can run the line before the
  owner decides;
- every precondition of an automatic website release, forged on purpose: the key `release.webAutoRelease`
  rewritten by inline code, the ruling line written by inline code or `patch`, a stamp file written by hand. Each is a route the guard does not read, so switching auto-release on means trusting
  the agent; the boundary that still holds is branch protection on the production branch that the agent's
  login cannot bypass;
- a command assembled at run time (a variable, string concatenation in inline code, an alias, a function);
- a program that is not on the list, or a new subcommand of one that is;
- a wildcard that happens to match a protected or credential file (`rm tools/gloop/g*`, `cat .e*`);
- file names that reach a program through `xargs`. Input from a pipe is not read (`echo .env | xargs cat`); a
  here-string or here-document fed to xargs is read in its plain forms only (its items appended, or put where
  the `-I` mark stands), not with `-d`, `-n`/`-L` batches or an unusual mark. A guarded tool whose subcommand
  comes from xargs is refused whatever the input is;
- `>!` and `>>!` are refused outright, because zsh and bash disagree on which word is the file;
- a credential file reached by another route than its name as an argument of a program that prints files:
  an input redirection into a program that is not on the list of file printers (`cat < .env` and `cat<.env`
  are read, but `tr a b < .env`, `sort < .env` and `while read l; do …; done < .env` are not), a brace expansion (`cat .{env,envrc}`), a wildcard, inline code
  that opens it;
- a protected file changed by a route that is not a plain write: `git checkout <rev> -- <file>`, `git rm`,
  inline code that writes the file, a ticket or a go entry written by hand;
- a connector of a service that is not on the provider list, and anything done on another machine or in CI;
- free text in `--go` and `--what`, which is logged as written;
- an agent that edits or disables the hook by a route the hook does not see.

A command that passes the guard is not thereby allowed. What holds, and under which condition:

1. **The permission prompt**, when the go line is the command of a tool call and the session has prompts on.
   `go.mjs` refuses a go line that was not (no ticket), and the hook refuses a go where nobody answers.
2. **Each outward script verifying its own go** (`verifyGo`, `verify-go.mjs`), so starting it another way does
   nothing, short of forging the record.
3. **The owner steps**, which are the only part outside this machine: branch protection on the production
   branch that the login on this machine cannot bypass alone (`branch-protection`), and credentials with the
   least rights that do the job. Without them, nothing here stops an agent that sets out to push.

### Other coding agents (`agent-hook.mjs`)

`node tools/gloop/agent-hook.mjs codex|gemini` is the hook command for Codex and Gemini CLI. It reads the
agent's hook call, rewrites it as the call `guard.mjs` reads (shell command, file write, file edit, connector
tool), runs `guard.mjs`, and answers in the agent's form: exit 2 with the reason on stderr for a block.

- **A go line is refused there.** Neither agent lets a hook raise a permission prompt (Codex reports an
  "ask" answer as unsupported and runs the call), so a go that the agent ran would be a go nobody saw. The
  adapter blocks the line, removes the ticket `guard.mjs` wrote for it, and tells the agent to hand the line
  to the owner. `go.mjs` treats a terminal that a coding agent opened as no terminal (it looks for the
  variables agents set, such as `CODEX_THREAD_ID` and `GEMINI_CLI`), so the line cannot run there without a
  ticket either. The owner runs it in a terminal of their own.
- **A Codex patch is judged file by file.** `apply_patch` carries one patch for several files; each file is
  given to `guard.mjs` as a write of the text the file would have afterwards. Marker lines are read with the
  blanks around them removed. A patch that names no file, or has a line that looks like a file marker and is
  not exactly one (`*** update file:`, `***Update File:`), is refused: it could touch a file nobody checked.
  A patch that does not fit a file as it is has an unknown result; that passes for an ordinary file and is
  refused for `docs/decisions.md` and the files whose keys the consent gate reads. The same holds for an Edit
  in any agent whose old text is not in the file exactly: the editing tool may still find it by looser
  matching, so the hook refuses instead of assuming nothing changes.
- **When it does not run.** Codex loads `.codex/hooks.json` only in a trusted project and skips a hook until
  the owner trusts it in `/hooks`. Gemini CLI runs project hooks only in a trusted folder. Until then nothing
  in the repository stops a direct deploy command in those agents; `go.mjs` still refuses a go.
- Both agents let the call go on when a hook fails to run. The adapter exits 1 in that case.

### Other core scripts

| Script | Use |
|---|---|
| `conf.mjs get [--local] <key>` · `conf.mjs final <key>` | Print one value from `gloop.config.json` or `gloop.local.json`. Exit 1 and the key's name when it is missing; `final` also exits 1 while the value is a placeholder. Use it in every bash script instead of a literal port or device name. |
| `doctor.mjs [--allocate] [--probe] [--need <key>[,<key>…]] [--resume [--clean]] [--json]` | The tools each installed piece declares (and `config.tools`), local keys per piece with their shape, disk floor and load (`config.doctor`). A key only the owner writes (`dockerHost`) that is not there yet is a `todo` line naming the pending owner step, not a `FAIL`, and doctor exits 0; `--need <key>` says the key is needed now (a gate that uses it is about to run), and then a missing one fails. `--allocate` fills `local.allocate` keys with values not in use on the machine; run it after installing pieces. `--probe` resolves host keys and tries their port. `--resume` **reports** stale locks, orphaned processes, worktrees, this project's containers and the state of its own simulators and emulators; `--resume --clean` **removes** this project's stale locks, orphaned processes, labelled containers and worktrees that are merged, clean and nobody's. It never removes a device. Prints key names, never values. The free-disk floor is `doctor.minFreeGb` in `gloop.config.json` (15 GB when unset); the variable `GLOOP_MIN_FREE_GB` overrides it for one run. |
| `worktree.mjs new <name> [--base <ref>] \| rm <name> [--force] \| list [--json] \| index \| prepare` | `list` prints each worktree's name, absolute path, branch and state. Worktrees in `.gloop/worktrees/<name>`, linked local files (`config.worktree.link`), hooks (`config.worktree.afterNew`, `beforeRm`), a per-worktree index for port offsets. `prepare` links the files and runs `afterNew` in a worktree another tool made. `rm` without `--force` and doctor's clean keep a worktree that is somebody's: an open phase in a run record (`.gloop/runs/<id>/record.json`) names it, a running process has its working directory inside it, or it has no commit yet and is less than a day old or of unknown age. What cannot be checked counts as in use. |
| `commit-check.mjs [--base] [--head] [--pr-title] \| --message-file <f> \| --headers` | A `fix` commit or PR touches a test file, or carries `No-Test-Reason:`, or changes only files that select no gate, or is covered by a later commit that touches a test and carries `Covers-Fix: <sha>`. Test files start with `Protects: …` and a second comment line. Patterns: `config.tests`. The rule is `untestedFixes` in `lib.mjs`, shared with the release check. |
| `setup.mjs list \| pending [<id>…] [--verify] \| done <id> [--date] [--note] \| add --json` | Owner steps in `docs/setup.md`. `list` and `pending` run nothing; they print each step's `verify` command. `pending <id>` shows only the named steps, so `pending <id> --verify` checks one step without running the others' commands (one of which asks the hosting service). `pending --verify` prints each command, then runs the allowed ones without a shell (20 s limit, output discarded) and shows a passing one as "VERIFIED, not yet marked done". It ends with one result line per step checked, `verify <id>: verified …`, `not verified (<why>)` or `no read-only check exists for this step`. It never marks a step: `done <id>` is run when the owner confirms. `add` refuses a step whose verify command would be refused. |

Containers: doctor removes only containers labelled `gloop.project=<slug>`, and only when the endpoint of
the docker context in `gloop.local.json` is listed in `testdbAllowEndpoints` (or `dockerAllowEndpoints`). A
container that only has a matching name is reported and left alone. A piece that starts containers must set
that label.

### Meta-tests (`meta` gate)

`gates.json` is consistent; every path rule matches a file; every script a gate names exists; every `*.sh`
parses, writes `${var}` and never `$var` (single-quoted awk and perl programs are exempt; a line may opt out
with `# lint:allow-bare-var`, except when a non-ASCII character follows the variable); no script contains a
literal port or a home directory path (`lint:allow-literal` on the line opts out); `AGENTS.md` is within
`config.agentsMd.maxLines` (170 in a new project) and every bullet has its `[enforced: …]` or `[unenforced date]` tag with
existing paths; `gloop.local.json` is ignored; `gloop.config.json` holds no home path or IP address; the
guard hook is wired and no guarded pattern was dropped; engine files match their recorded hashes; test files
carry their header lines.

### Verify commands

The text of a verify command lives in a tracked file (`docs/setup.md`), so it is treated as untrusted: nothing
runs it unless someone passes `--verify`, and then it must pass `verifyArgv` in `tools/gloop/lib.mjs`.

- No shell. The command is split into arguments (single and double quotes group words; a leading `~/` becomes
  the home directory) and started directly. A semicolon, pipe, ampersand, dollar sign, backtick, angle bracket,
  parenthesis, backslash or line break refuses it. A step that needs two checks becomes two steps, or `null`.
- The program and its form must be one of:

| Program | Allowed forms |
|---|---|
| `test`, `ls` | any arguments |
| `grep` | a pattern plus at least one file; no `-r` |
| `git` | `remote get-url <name>`, `remote -v`, `config <key>` (one key, no value), `rev-parse`, `status`, `ls-files`, `ls-remote <remote name>` with only `--heads`, `--tags`, `--exit-code`, `-q`, `--refs`, `log`, `branch --list`, `tag -l`, `describe`, `show-ref`, each with its own short list of flags. Never `-C` or `-c`. It runs with `core.fsmonitor=false` and `safe.bareRepository=explicit`. |
| `gh` | `auth status`, `repo view`, `api <path>` with only `--jq` and `--paginate`, `secret list`, `variable list`, `run list`, `pr list`, `pr view`, `release list`, `release view`, with listing flags only. |
| `node tools/gloop/<script>.mjs`, `bash tools/gloop/<script>.sh` | Only a script + first-words pair that is declared read-only: core's (`stamp.mjs verify`, `stamp.mjs tree`, `conf.mjs get`, `conf.mjs final`, `setup.mjs list`, `worktree.mjs list`, `doctor.mjs`, `check.mjs --plan`) and the `readOnly` pairs of the installed pieces (at `validate` time: of the piece and the pieces it requires). Never with `--`, `--go`, `--write`, `--clean`, `--kill`, `--allocate`, `--force`, `--fix`, `--apply`, `--verify`. |
| `docker` | `ps`, `images`, `inspect <name>`, `version`, `info`, `context ls`, `context inspect <name>`, each optionally after `--context <name>`, with listing flags only (`--all`, `--quiet`, `--filter`, `--format`, …). Never `-H`, `--host`, `--config` or a TLS flag. |
| others | Each form whole, with nothing after it but what is listed: `xcrun simctl list [devices\|devicetypes\|runtimes\|pairs] [available] [-j]`, `adb devices [-l]`, `xcodebuild -version`, `xcode-select -p`, `java -version`, `supabase projects\|functions\|migration\|secrets list [--linked\|--local] [-o <format>]`, `vercel whoami`, `wrangler whoami`, `fastlane --version`. No flag that names another endpoint, profile, config file or directory (`--project-ref`, `--db-url`, `--workdir`, `--cwd`, `--config`, `--token`, `-s`). |

A check that needs the owner's go, a project script outside `tools/gloop/`, or a test run is not a verify
command: set `verify` to `null` and name the command in the step text. To allow a new read-only form of your
own script, declare it in `readOnly` and keep that form read-only; do not loosen the character rule.

## What each mechanism prevents

| Mechanism | Incident class |
|---|---|
| Watchdog | A build or UI test at 0% CPU for hours while an agent waits for its result. |
| Locks, all or nothing, with a guard process | Two agents driving one simulator or one build cache; locks left by killed sessions; orphaned test servers. |
| Stale-process sweep, `doctor --resume` | A dead session's processes, worktrees and containers breaking the next one. |
| Worktree ownership checks | A clean-up in one session deleting the worktree another session had just made. |
| Value checks in the installer, `defaults` and `set` | A project name or id breaking out of a script or config file; installs blocked for days on an id nobody had chosen. |
| Stamp by tree hash | A rebase or late edit after testing shipped content nobody tested. |
| Unknown path selects all gates | A new folder that no rule claimed slipped through with no tests. |
| Exit codes, no pipes in gates | `cmd \| tail` reported success for a failed run. |
| Missing tool or key is red | A smoke test skipped silently for weeks because a key was absent. |
| Config and local file split, allocation | Machine facts synced to other machines as false facts; two projects sharing a device or a port. |
| `go.mjs` behind a permission prompt, scripts that verify their own go, guard hook | Deploys and uploads done on the strength of prose rules; a deploy command with a mistyped flag; an agent writing its own approval. |
| Ticket from the hook, go.mjs pid in the entry | A "release script" full of go lines that nobody was asked about; a go reused after its run was killed. |
| Connector tools limited to reading | A migration or deploy applied through a hosted service's connector, with no log and no check. |
| One go, one command; redacted log | One approval stretched over several actions; a token committed with the log. |
| Engine and seed split, hashes, `upgrade` | Copied harness scripts diverging per project with no way back. |
| `${var}` lint | bash 3.2 reading a non-ASCII character after `$var` as part of the name and aborting. |
| AGENTS.md budget and enforcement tags | Rules files growing until nobody reads them; rules with no check being skipped. |
| Fix touches a test, test headers | The same bug fixed twice; tests whose purpose nobody can tell. |
| Owner steps in `docs/setup.md` | Irreversible and long-lead owner tasks discovered by failure. |
| Spec items with ids, each named by an acceptance item (`spec` piece) | A paragraph of the spec that no feature picked up and nobody noticed. |
| Results gate that reads what the runners reported (`spec` piece) | A test that exists in the tree and is skipped, filtered out or missing from the project file, counted as proof. |
| Learnings entry per fix, with the kind of mistake and its guard (`spec` piece) | One instance fixed and the same kind of bug back a week later, on the other platform or the next screen. |

## How to write a piece

1. Create `assets/pieces/<name>/piece.json`, `files/`, `test/`. Run `node scripts/gloop.mjs validate <name>`
   until it prints `ok`.
2. Decide engine or seed per file. A script the project should never edit is an engine file: start it with
   `# gloop-engine` or `// gloop-engine` (after the shebang). Skeleton code, config and docs are seeds.
3. Never write a port, device name, host, account or home path in a file. Declare the key in `local.keys`
   (with its `shape`, and `why` and `step` so doctor can say what is missing) or `local.allocate`, and read it
   with `conf.mjs get --local <key>`. Public ids go in `config`, come from `--set`, or get a `defaults` entry
   when the owner may not know them on day 0. Everything a gate writes (build output, reports, caches, derived
   data) must be ignored by git: list the paths under `gitignore`. Otherwise `check.mjs` sees the tree change
   during the run and refuses to stamp (exit 4).
4. List the command-line tools your scripts call under `tools`, each with a `check` and a `why`.
5. Every command that takes a device or builds something heavy becomes a gate with `locks`, `stallSec` and, if
   useful, `onHang`. Add the path rules that select it. Every `match` must match a file your piece installs.
6. A command that deploys, uploads, changes a secret or costs money:
   - put it in an engine script that begins with the `verifyGo` check (Node) or the `verify-go.mjs` line (bash),
     so it does nothing when started without its own go;
   - add its ask rules to `permissions.ask` (plain and `npx` form), and a `guard.rules` entry
     `{"script": "<your script>", "sub": [...]}` for the script itself;
   - write it in docs as the whole line `node tools/gloop/go.mjs --go "…" --what "…" -- <one command>`,
     with literal arguments, never inside `sh -c`, never after `cd … &&` (use `--cwd`), and never as a line of
     a script: a go line runs only as the command itself;
   - a test that starts `go.mjs --go` first hands the same line to the guard hook, as the harness does (see
     `hookCall` and `goLine` in `assets/pieces/core/test/helpers.mjs`).
7. Give every owner step a `verify` that only reads, or `null`. To use your own script there, declare the
   form in `readOnly`.
8. In bash: `${var}` always, bash 3.2 only, reject unknown flags with exit 2, state the exit codes in the header.
   In Node: ESM, no dependencies. `./lib.mjs` exports, among others: `parseArgs`, `fail`, `repoRoot`,
   `mainRoot`, `loadConfig`, `loadLocal`, `loadGates`, `planGates`, `selectsNoGates`, `isInertPath`,
   `matchGlob(glob, path)`, `matchAny(path, globs)`, `treeHash`, `listFiles`, `git`, `tryGit`, `verifyGo`,
   `validSlug`, `placeholderKeys`, `testPatterns`, `untestedFixes`, `isFixSubject`, `hasNoTestReason`,
   `featureOf`, `TRAILERS`. Use these instead of a copy: one rule, one implementation.
9. Test files start with `// Protects: …` and `// Scope: …`. Build a real project in a temp directory with the
   installer (see `assets/pieces/core/test/helpers.mjs`), add your piece, and test red as well as green.
   Remove `NODE_TEST_CONTEXT` from the environment of any `node --test` you start from a test.
10. Prove it: in a temp directory run `init`, commit, `add <name>`, then `node tools/gloop/check.mjs --all`.
    The `meta` gate must stay green with your piece installed, and `scripts/integration.test.mjs` installs
    every piece together: add yours to its list.
