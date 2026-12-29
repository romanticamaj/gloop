# Intake: the day-0 questions

Ask these in one message. Each has a default; "decide later" is a valid answer and is recorded as such.
Skip what the user already told you. Write every answer with today's date into `docs/decisions.md`, and the
values that scripts read into `gloop.config.json` (public) or `gloop.local.json` (this machine) as the
last column says.

| # | Question | Default | Where the answer goes |
|---|---|---|---|
| 1 | **Stack.** Two native apps (SwiftUI + Compose), or one codebase (Expo/React Native, Flutter)? Backend on Supabase? Website on Next.js with Vercel? | Native apps, Supabase, Next.js on Vercel: the only stacks with tested templates here | `docs/decisions.md` only. It decides which pieces step 4 installs |
| 2 | Product name and slug | none; must be given | `init --name --slug` (the slug is in paths and labels and cannot be changed later) |
| 3 | Which surfaces exist on day 0: iOS, Android, website, backend | only what the first milestone needs | `init --surfaces` records the list; `add <piece>` installs each |
| 4 | Phones only, or tablets too | phones and tablets (tablet runs found bugs phone runs missed) | `docs/decisions.md` only. Both device gates are installed either way; "phones only" is the owner's ruling to remove the two tablet gates from `gates.json`, recorded with its date |
| 5 | Bundle id and Android package name | decide later. The placeholder is `com.example.<slug without dashes>` on both platforms; `add ios` and `add android` use it when no id is given | given now: `add ios --set bundleId=<id>`, `add android --set androidPackage=<id>`. Given later: `node <skill>/scripts/gloop.mjs set bundleId=<id> androidPackage=<id>` (rewrites every seed file that holds the placeholder). They cannot change after the first upload, and a release is blocked while the placeholder is in place |
| 6 | Sign-in: none, email, Apple, Google | none on day 0 | `docs/decisions.md` only |
| 7 | Push notifications | none on day 0 | `docs/decisions.md` only |
| 8 | Branch names | `dev` for integration (default branch), `main` for production | `init --set branches.integration=<name> --set branches.production=<name>`; they cannot be changed later |
| 9 | Is the GitHub repo private, and under which account | private | `docs/decisions.md` records "private"; the account name is said to the owner step `git-remote` and written nowhere tracked. No script reads it |
| 10 | Language for docs, commit messages and reports to the owner | English docs and commits; reports in the language the owner writes in | `docs/decisions.md`, one line in `AGENTS.md` |
| 11 | Where containers for tests run, if this machine has no Docker daemon | ask; it is a machine fact | on day 0, the context name only, into the untracked machine file: `node <skill>/scripts/gloop.mjs set --local dockerContext=<name>` (accepted before `testdb` is installed). When `testdb` is installed: `set --local testdbAllowEndpoints=<endpoint>`; `dockerHost` is refused by `set --local` (the guard reads it as policy), so the owner writes it into `gloop.local.json` by hand. Shapes and how to find the values: `backend.md`, "Docker host" |
| 12 | Store accounts: Apple team, and whether the Play developer account is personal or an organisation | decide later; a personal Play account needs 12 testers for 14 days of closed testing before production, so the clock matters | `docs/decisions.md`; the team id goes in `gloop.local.json` as `appleTeamId` (owner step `ios-team-id`) |
| 13 | **Build order.** Which feature first, if the owner already has a list | the order the owner names them in | nothing on day 0; `gloop-feature` writes it into each manifest's `order` |
| 14 | **The product in one paragraph**: who it is for and what it does | write it from what the owner already said and show it to them; ask only when nothing was said | the top of `AGENTS.md` (step 2), so every later session reads it first |

`gloop.config.json` has no setter for free-form answers: a value goes there only through `init`,
`add --set` or `gloop.mjs set`, and only when a script reads it. Everything else is a dated line in
`docs/decisions.md`. There is no "stack" key: the stack is the set of installed pieces plus, for another
stack, the gate entries you write by hand.

## The stack question, said plainly

Tell the owner what was recorded in the three shipped products these rules come from ("the reference
projects"; where a number is quoted, it is from their history) before they choose:

- Two native apps: best platform fit, and the only templates this skill has run on real simulators. The cost:
  every user-visible behaviour is implemented and tested twice; in the reference app, a third of the fix
  commits touched only one platform until a parity table and its check were added; a full device gate over
  phone and tablet on both platforms took about ninety minutes.
- One codebase: the parity problem mostly disappears. This skill then gives you the engine (check runner,
  stamps, locks, watchdog, consent gate), the feature loop and the release procedure, but no app template;
  you write the gate entries in `app.md` §8 into `gates.json` yourself (they were not run here) and the
  first feature pays for setting up its UI test runner.

Record the choice and the reason. Do not choose silently.

## What not to ask on day 0

Anything a later piece asks when it is installed: store listing text, reviewer account, analytics, crash
reporting, domains, performance budgets. Asking early produces answers nobody remembers.
