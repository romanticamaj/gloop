# Coding agents in this repository

The rules are in `AGENTS.md`. `CLAUDE.md` and `GEMINI.md` only bring that file in, so every agent reads the
same text. The procedures are the three gloop skills. They were written in Claude Code and name its tools;
this page says what to read differently in another agent.

| | Claude Code | Codex | Gemini CLI | Another agent |
|---|---|---|---|---|
| Reads the rules from | `CLAUDE.md`, which imports `AGENTS.md` | `AGENTS.md` | `GEMINI.md`, which imports `AGENTS.md` | `AGENTS.md`, if the agent reads that file |
| Guard hook | `.claude/settings.json` | `.codex/hooks.json` | `.gemini/settings.json` | none |
| What the owner does once | nothing | trusts the project, then trusts the hook in `/hooks` | trusts the folder when asked | nothing |
| A deploy, upload or production push typed directly | blocked by the hook | blocked by the hook | blocked by the hook | not blocked; only the agent's own approval prompt stands in the way |
| A go (`node tools/gloop/go.mjs --go …`) | the agent runs the line and the owner answers the permission prompt | the owner runs the line in their own terminal | the owner runs the line in their own terminal | the owner runs the line in their own terminal |
| "The Edit tool" in a procedure | Edit, Write | `apply_patch` | `replace`, `write_file` | the agent's file-editing tool |
| "A subagent", "an independent review" | a subagent that is given `docs/agent-rules.md` | a subagent, or `codex review` | a subagent | a second session that starts with no context |
| Connector tools of a hosting service | `mcp__<server>__<tool>` | `mcp__<server>__<tool>` | `mcp_<server>_<tool>` | not checked |
| A milestone run | the Workflow script, or one feature after another | one feature after another | one feature after another | one feature after another |

## A go outside Claude Code

Codex and Gemini CLI give a hook no way to put a permission prompt in front of the owner. A go that an
agent ran there would be a go nobody was asked about, so it does not run: the hook refuses the line, and
`go.mjs` refuses it again because no prompt was recorded for it.

1. Ask the owner, as the procedure says, and wait for their words.
2. Give them the complete go line, with their words after `--go`, and say it is run from the project root.
3. The owner runs it in a terminal of their own, not one the agent opened.
4. When they say it finished, read the last entries of `ops/go-log.jsonl` and go on with the step after the go.

Do not look for another way to run the command. A refusal here is the gate working.

An automatic website release (`release.webAutoRelease`) is the one action that runs without a prompt in
Claude Code. It has not been tried in another agent; treat it there as a go the owner runs.

## When the hook is not running

- **Codex** skips a hook until the owner has trusted the project and then the hook itself (`/hooks`). A
  session started with approvals off reports that to the hook, and a go is refused there as well.
- **Gemini CLI** runs project hooks only in a trusted folder, and versions before 0.36 run the hook after
  the approval prompt, not before it.
- **Any agent without the hook** still cannot run a go: `go.mjs` needs the record the hook leaves, or a
  terminal no agent opened. A direct `fastlane`, `supabase db push` or `git push` to production is not
  stopped by anything in this repository there; branch protection and narrow tokens are (owner steps).

The hook catches the usual spellings of a deploy. It is a seat belt against accidents, not a lock.
