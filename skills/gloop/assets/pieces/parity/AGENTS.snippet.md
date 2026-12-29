### Two platforms, one behaviour (`docs/parity/behaviors.json`, `shared/vectors/`)
- Every behaviour a user can see has one test on iOS and one on Android, paired in `docs/parity/behaviors.json`; name them alike and note "Same case on <platform>: <Class.test>". [enforced: tools/gloop/parity.mjs]
- A fix that changes one platform's app code also updates the table, or carries `No-Parity-Reason: <why>`. Check the other platform before you finish. [enforced: tools/gloop/parity.mjs]
- A rule both apps implement is a pure function in each `Domain` module, with its cases in `shared/vectors/<name>.json` read by both platforms' unit tests. [enforced: tools/gloop/parity.mjs]
