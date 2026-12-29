# ops

Records of what was done to production. Nothing here is a secret.

- `go-log.jsonl`: written by `node tools/gloop/go.mjs`, two lines per consented action joined by `id`: a start
  line (`id`, `at`, `pid`, `what`, `go`, `cmd`, `sums`) before the command runs and a result line with `exit` after it. A
  start line with no result line is a run that was killed. Never edit it by hand.
  What it holds: the program, its subcommand words, plain arguments (names, paths, branch names, commit ids)
  and the values of a few harmless flags; every other value is `***`, and `sums` are hashes of the real command
  line keyed with a key that is never written down, so they cannot be used to test a guess for a `***`. `go` and
  `what` are free text with tokens, `password: value` pairs, e-mail addresses and phone-like numbers removed and
  cut at 200 characters; anything else is logged as written. This file is committed and pushed: do not put
  personal details or anything secret in the go text.
  go.mjs refuses a secret value on the command line in the forms it can recognise; it cannot recognise them all.
- `rollouts/<date>-<name>.md`: one file per change that needs more than one production step. Write the ordered
  steps and what breaks if the order is reversed before the first step; pass the file to `go.mjs --rollout` so
  each step records who said go and how it ended.

Changes under `ops/` select no gate, so logging an action does not void the stamp of the tree that was checked.
