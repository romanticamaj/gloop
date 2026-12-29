# Features

One file per feature: `features/<id>.json`. A feature is one branch that lands on the integration branch in
one piece. This folder holds what is going to be built; `backlog.md` holds ideas that are not features yet.

Nothing here says whether a feature is done. Ask the script:

```bash
node tools/gloop/features.mjs status            # every feature: done, in-flight, ready, blocked …
node tools/gloop/features.mjs next              # the one to work on now, and why
node tools/gloop/features.mjs feature-status <id>   # per acceptance item: test exists? green?
node tools/gloop/features.mjs validate          # after any edit in this folder
```

## A feature

```json
{
  "schema": "gloop.feature.v1",
  "id": "list-rename",
  "title": "Rename a list",
  "risk": "normal",
  "dependsOn": ["list-create"],
  "surfaces": ["ios"],
  "acceptance": [
    {
      "id": "saves",
      "text": "Renaming a list saves the new name and shows it in the list of lists without a reload.",
      "test": "unit: apps/ios/Tests/ListStoreTests.swift :: testRenameSavesAndPublishes"
    },
    {
      "id": "empty-refused",
      "text": "An empty name is refused; the old name stays and the field says why.",
      "test": "ui: apps/ios/UITests/RenameListTests.swift :: testEmptyNameIsRefused"
    }
  ],
  "ownerVerify": true
}
```

| Key | Meaning |
|---|---|
| `id` | Lowercase letters, digits, hyphens. Never reused. It is the commit trailer: `Feature: list-rename`. |
| `title` | What the user gets, in a few words. |
| `risk` | `low`, `normal` or `high`. Sets how deep the review goes (below). |
| `dependsOn` | Ids that must be merged first. No cycles; every id must exist. |
| `order` | Optional whole number: the owner's build order. `features.mjs next` picks the ready feature with the lowest one; features without it come last. `features.mjs add` gives the next free ten. Dependencies win over order. |
| `surfaces` | Where it lands: `ios`, `android`, `web`, `backend`, `shared`, … At least one. |
| `acceptance` | At least one item. Each has an `id`, a `text` and a `test`, and may have `spec`: the ids of the spec items it proves (`["AUTH-1"]`, see `docs/spec/README.md` when the `spec` piece is installed). |
| `ownerVerify` | `true` when the owner must look at the result before it counts as done. |
| `specRefs` | Optional. `"docs/spec.md#Heading"`; the file and heading must exist. |

There is no `status`, `done` or `passes` key, and `validate` refuses one. A stored status is right on the day
it is written and wrong a week later.

## An acceptance item

An acceptance item is finished when **a test exists that fails without the change and passes with it**.
So every item names its test before any code is written:

```
"test": "<layer>: <file> :: <test name>"      a named test in a file
"test": "<layer>: <file>"                     the whole file is the test
"test": "<layer>: <test name>"                found by searching the tree for the name
"test": "manual: <who checks what, and when>" only when no machine can check it
```

Layers come from `features.layers` in `gloop.config.json` (default: `unit`, `integration`, `contract`,
`db`, `ui`, `e2e`, `manual`).

Write the `text` so that two people would agree on whether it holds:

| Weak | Better |
|---|---|
| "Rename works." | "Renaming a list saves the new name and shows it in the list of lists without a reload." |
| "Handles errors." | "When the save fails, the old name stays, and a message offers to try again." |
| "Fast enough." | "The list of 500 items scrolls without a dropped frame on the reference phone (manual: owner, before release)." |

A `manual` item is a promise that a person will check. Keep them few, say who and when, and record the
result with `features.mjs result <id> <item> pass|fail`. A manual item does not hold a landing back, so
pair it with `ownerVerify: true` or with a milestone exit criterion; otherwise nobody is asked.

## Risk

| `risk` | Use it for | What runs |
|---|---|---|
| `low` | Copy, layout, a contained change with one acceptance item | Plan in a few lines, build test-first, self-review of the diff, `check --changed` |
| `normal` | Most features | Saved plan, build test-first, an independent review of the diff against the acceptance items, at most 2 fix rounds |
| `high` | Sign-in, permissions, payments, data migrations, deletion, anything that touches other people's data | As `normal`, plus a second review for security and data loss, and the owner looks before it counts as done |

Raise the risk one step for the first feature on a new surface, and whenever a feature touches authentication,
access rules, money or stored user data, however small it looks.

## Sizing

A feature is the right size when one session can plan it, build it, get it reviewed and land it, with at most
two fix rounds. Split it when any of these is true (`validate` warns about the first two):

- It has more than 5 acceptance items.
- It lists two platforms that each need their own code (`ios` and `android`).
- Its title joins two things with "and".
- It needs a schema or contract change and the screen that uses it.
- It needs a device run and code on more than one layer.

`node tools/gloop/features.mjs split <id> --into <a>,<b>` makes the parts and re-points whatever
depended on the original. You then hand out the acceptance items.

## A feature on two platforms

Do not write one feature that covers both apps. Slice it in this order, each slice its own feature:

1. **Contract** (`surfaces: ["backend"]` or `["shared"]`): the migration, the endpoint, or the shared test
   vectors. Skip it when nothing is shared.
2. **Platform A** (`dependsOn` the contract): domain logic, screen and tests. Decisions about behaviour are
   made here.
3. **Platform B** (`dependsOn` platform A): the same behaviour, the same vectors, the same behaviour ids.
   It decides nothing new; if it has to, the decision goes back into platform A's acceptance text first.

Name them so the pairing is visible: `list-rename-contract`, `list-rename-ios`, `list-rename-android`.
When the project has the parity table, the row for the behaviour closes when platform B lands.

## Changing this folder

Adding, splitting, deferring or rewording an acceptance item is a scope change. It lands as a docs commit
that changes the manifest and `docs/decisions.md` together, and says who decided. An agent does not weaken an
acceptance item to make a feature pass.
