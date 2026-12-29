# What a failure leaves behind

Read this when something failed that a test should have caught, and before every `fix:` commit in a project
with the `spec` piece (`tools/gloop/spec.mjs` exists). Without that piece, the small loop is all there is.

A bug a person found, a gate that went red on
the integration branch, a red nightly run, a crash in production: each means a test was missing. The fix is
the small loop, and it leaves three things, in this order:

1. **The failing test**, as always. If the behaviour was never written down, or was written down wrongly,
   add or change the spec item first (`docs/spec/`), in the same commit as its test.
2. **The kind of mistake.** Ask what let this through, not what line was wrong: "only the happy path was
   tested", "one platform was fixed and the other forgotten", "the test exists and was never run". Then pick
   the guard for the kind: more cases in a shared vector file, a test on the other platform, a check in a
   script. One more test for the one instance is the least you may do, and often not enough.
3. **The entry:**
   ```bash
   node tools/gloop/spec.mjs learn --title "<what went wrong, one line>" --symptom "<what was seen>" \
     --cause "<the root cause>" --class "<the kind of mistake>" \
     --guard "<layer>: <test file> :: <test name>" --spec <ID>      # --guard may repeat; also "gate: <name>", "rule: <file>", "none (<why>)"
   ```
   The `spec` gate refuses a `fix` commit without an entry or a `No-Learning-Reason: <why>` trailer. A test
   named as a guard is required from then on: the last gate of every check (`spec-results`) reads what the
   test runners reported and is red when that test was skipped, filtered out or not run.

`spec-results` red on a test that "exists": the runner did not run it. Read its message (it lists what did
run in that file), then fix the runner's pattern, the project file or the skip. Do not rename the test in the
manifest to match something else that ran.

## Reading the results gate

`spec-results` runs last in every check and prints one block per problem:

| It says | Meaning | What to do |
|---|---|---|
| `skipped` | The test ran as skipped, ignored or todo | Remove the skip, or change the acceptance item with the owner (`decisions.md`). A skipped test proves nothing |
| `not-run` | Every gate that could run it ran, and none reported it | The runner does not reach it: the file is outside the runner's pattern, not in the Xcode target, filtered by `-only`, or renamed. The message lists what did run in that file. If it says the gate printed nothing gloop can read, have the runner write JUnit XML and name it under `spec.results.<gate>` in `gloop.config.json` |
| `not checked` | A gate that could run it did not run this time (a `--level fast` run, a gate named with `--gate`) | Nothing in this run. It is not a pass: see below |
| `failed` | It failed in a gate that was reported green | The gate's script lost the failure; fix the script first |

`node tools/gloop/spec.mjs results --json` gives the same per test, for the last check run on these files.

`spec-results` judges the gates of its own run. `stamp.mjs verify` (landing, release) therefore does not
count it for a gate that went green in another run, and says `spec-results was green, but it did not judge
this run of <gate>`. Its verdict is over the gates of one run, never pieced together from two, so run the
needed gates in one check: verify prints the command. A check without `--gate` always includes `spec-results`.
