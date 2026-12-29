# Security

## What gloop protects, and how far

gloop installs a consent gate into a project: a deploy, a store upload, a production push or a secret change
runs only through `tools/gloop/go.mjs`, and a hook (`tools/gloop/guard.mjs`) stops the usual direct
spellings of those commands.

The hook is a seat belt against accidents. It reads shell text with its own reader, not a real shell, and an
agent that can edit files and run commands can get around it on purpose. The boundaries that hold are
outside the agent: the permission prompt of the coding agent, branch protection on the production branch,
and tokens that cannot do more than their job. `skills/gloop/references/pieces.md` lists what the guard does
not catch.

How much of this is active depends on the coding agent. The README has the table.

## What counts as a vulnerability here

- A command an agent would plausibly type by accident that deploys, uploads, pushes to production or changes
  a secret without the owner being asked.
- A way for `go.mjs` to run its command when no person approved that exact line.
- A script that writes a key, a token or a private path into a tracked file, a log or a commit.
- Anything in the installer that writes outside the project folder it was pointed at.

A spelling that only works when the agent sets out to deceive the guard (unusual quoting, a generated
script, a renamed binary) is a known limit. It is still worth an issue, and it is not treated as urgent.

## Reporting

Use **Security → Report a vulnerability** on this repository (a private advisory). Include the command or
the hook input, what happened and what should have happened. Please do not open a public issue for a way to
deploy without consent until it is fixed.

There is no bounty. Reports get an answer, a fix with a test, and credit in the changelog if you want it.

## Versions

The latest release is the supported one. A fix reaches a project through `gloop.mjs upgrade`.
