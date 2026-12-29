# Learnings

What went wrong, why, and what now stops that kind of mistake. Newest first. Every fix adds an entry
(`node tools/gloop/spec.mjs learn …` writes one), or its commit says why there is nothing to learn:
`No-Learning-Reason: <why>`.

```
## 2026-12-29 | A used sign-in link still signed the person in
- Symptom: A link opened a second time signed the person in again.
- Cause: The token was checked for its expiry time and never marked as used.
- Class: A rule in the spec that only the happy path was tested for.
- Guard: e2e: web/e2e/sign-in.spec.mjs :: a used link is refused
- Spec: AUTH-2
```

- **Symptom**: what a person or a test saw.
- **Cause**: the root cause, not the line that was changed.
- **Class**: what kind of mistake this was. The guard is chosen for the kind, not only for this one case:
  if one platform was fixed and the other forgotten, the guard is a check that compares the two, not one
  more test on the platform that was fixed.
- **Guard**: what now stops it, one per line: a test (`<layer>: <file> :: <test name>`, as in a feature
  manifest), `gate: <name>`, `rule: <file>` for a script or a meta-test, or `none (<why nothing can check
  it>)`. A test named here must keep running and passing, like the tests of the acceptance items.
- **Spec**: the spec items that were added or changed because of this, when the spec was silent or wrong.

