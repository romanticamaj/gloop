# Setup state: {{APP_NAME}}

This file is how a new session learns where setup stands without asking the owner again.
Read it first, then run `node tools/gloop/doctor.mjs --resume` and `node tools/gloop/setup.mjs pending`.

## Facts

- Product: {{APP_NAME}} (`{{APP_SLUG}}`). Surfaces: {{SURFACES}}. Set up on {{TODAY}}.
- Public ids, branch names and installed pieces: `gloop.config.json` (tracked).
- This machine's facts (device names, ports, docker context, credential locations): `gloop.local.json`
  (untracked). `node tools/gloop/doctor.mjs` names the keys that are missing.
- Decisions: `docs/decisions.md`.

## Owner steps

Things only the owner can do. Do not edit these lines by hand: use
`node tools/gloop/setup.mjs done <id>` when the owner says a step is finished, after running its `verify` command.

<!-- gloop:owner-steps:start -->
<!-- gloop:owner-steps:end -->

## What is next

No "next command" is written here: such a line goes stale. Ask the scripts, which read the current state:

- `node tools/gloop/setup.mjs pending`: what the owner still owes (`pending <id> --verify` checks one step).
- `node tools/gloop/doctor.mjs --resume`: what a dead session left behind.
- `node tools/gloop/features.mjs handoff`, then `next` (once the features piece is installed): what is in
  flight and what to build now.
- Before the first feature, `node tools/gloop/check.mjs --all` must be green.

## Where the procedures are

The step-by-step procedures are not in this repository. They are the three skills of the `gloop` plugin:
`gloop` (set up, add a piece, upgrade), `gloop-feature` (build and land one feature) and `gloop-ship`
(release).

- **The plugin is installed** (a plugin in Claude Code or Codex, an extension in Gemini CLI, or the three
  skill folders copied into the agent's skills directory): call the skill by its name. `docs/agents.md` says
  what differs between agents. `<skill>` in a printed command is the folder
  `node tools/gloop/conf.mjs get --local gloopSkill` prints (where the installer last ran from on this
  machine; the other two skills are its neighbours).
- **The plugin is not installed, or that folder is gone:** ask the owner to install the `gloop` plugin. Until
  then a session can still continue work in flight from what is on disk: `features.mjs handoff` and `next` say
  what to do, `features.mjs show <id>` gives the acceptance items, `AGENTS.md` says who may do what,
  `docs/agent-rules.md` is what subagents get, and every script under `tools/gloop/` prints its usage when
  called with a wrong flag. Do not improvise a release or an installer step without the skill: stop and ask.

## Notes
