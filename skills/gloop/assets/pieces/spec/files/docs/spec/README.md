# Spec

What the product does, written so that a test can prove each statement. One or more Markdown files in this
folder (`auth.md`, `lists.md`, …); this README is not read as spec.

## An item

A requirement is a list entry or a heading that starts with an id:

```
- **AUTH-1** A person signs in with a link sent to their email address.
- **AUTH-2** A link that was already used is refused, and the page offers to send a new one.
- **AUTH-3** (later) Sign in with a passkey.
```

| Part | Rule |
|---|---|
| id | Capital letters and digits, a dash, a number: `AUTH-1`, `LIST-12`, `PUSH-IOS-3`. Never reused, never renumbered. |
| text | One statement two people would judge the same way. Split a sentence joined by "and". |
| `(later)` | Right after the id: written down, not yet to be built. It needs no test until the mark is removed. |

Everything else in the file (headings, prose, tables, pictures) is context and is not checked. Text inside a
code fence is an example, not an item.

## From an item to a test

Every item without `(later)` is proven by a named test. The link is on the acceptance item of the feature
that builds it:

```json
{"id": "used-link", "text": "A used link is refused and the page offers a new one.",
 "test": "e2e: web/e2e/sign-in.spec.mjs :: a used link is refused", "spec": ["AUTH-2"]}
```

```bash
node tools/gloop/spec.mjs list     # every item and the tests that prove it; "NO TEST" where there is none
node tools/gloop/spec.mjs check    # red when an item has no test (gate `spec`, runs in every check)
```

So the order of work is: write or change the item, cut it into features whose acceptance items name it
(`gloop-feature`, intake), write the failing test, then the code. An item that turns out to be wrong is
changed here first, in the same commit as its test.

## A test counts when it ran

`node tools/gloop/check.mjs` ends with the gate `spec-results`. It reads what the test runners of that run
printed and wrote, and requires every test named by an acceptance item, by an entry in `docs/learnings.md`
or by a shared vector file to be among the tests that passed. A test that exists but was skipped, filtered
out, or never picked up by the runner is red, and so is a test whose gate ran and printed nothing gloop can
read. A test whose gate did not run this time is listed as not checked. That is not a pass: the stamp records
which gate runs `spec-results` judged, and landing and release ask for a run that judged the gates they need.

It reads the gates' own logs (XCTest, Swift Testing, `node --test`, Playwright's list reporter, Android
instrumentation, the database tests) and JUnit XML. For another runner, have it write JUnit XML and name the
file or folder under `spec.results.<gate>` in `gloop.config.json`.

## When something fails

A failure that reached a person, a later gate or production means a test was missing. The fix adds an entry to
`docs/learnings.md`; when the failure shows this spec was silent or wrong, the entry also names the item that
was added or changed here. See that file for the format.
