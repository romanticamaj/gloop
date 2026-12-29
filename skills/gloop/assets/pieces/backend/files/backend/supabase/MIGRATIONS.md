# Migration rules

Enforced by `backend/test/guards.test.mjs` (gate `backend-unit`) unless a line says otherwise.

## File name

`backend/supabase/migrations/<14-digit UTC timestamp>_<lower_snake_name>.sql`, for example `20260314093000_add_notes.sql`.
The version is the primary key of the applied-migrations table. Two files with one version: the second is skipped
as "already applied" or the push fails. A new file must sort after every migration already applied to production.

## Header

Every file starts with:

```sql
-- kind: additive
-- apply: before function <name> is deployed | no ordering
-- old-clients: <why the oldest app version still in use keeps working>
```

`kind` is one of:

| kind | Allowed | Needs |
|---|---|---|
| `additive` | new tables, nullable or defaulted columns, indexes, policies, functions | nothing more |
| `expand` | step 1 of a rename or type change: add the new shape next to the old one, keep both written | a later `contract` migration |
| `contract` | step 3: drop the old shape after every client that used it is gone | `-- after: <what shipped and when>` |
| `destructive` | anything that loses data or breaks a deployed client at once | `-- ruling: <owner's words, date>` and `-- restore: <how to get the data back>` |

A file whose kind is `additive` or `expand` is refused when it contains one of these (the word `column` is
optional in each form, as it is in SQL):

- any `drop …`: table, column, schema, type, function, policy, constraint, trigger, view, index, extension
  (allowed: `alter column … drop default` and `drop not null`, which loosen a column)
- `truncate`, `delete from`
- any `rename`
- `alter [column] <name> [set data] type`, `set not null`
- `disable row level security`

Dropping and re-creating a policy, trigger or index therefore goes in a `contract` file.

### This is a pattern check, not a SQL parser

Before matching, the test removes comments, the contents of strings (`'…'`, `E'…'`), quoted names (`"…"`) and
dollar-quoted bodies (`$$…$$`), so a keyword inside one of them neither hides a statement nor counts as one.
The body of a `do $$ … $$` block is kept and checked, because it runs when the migration is applied. The test
does not understand what a statement does. The reviewer still reads by eye:

- **Function and trigger bodies** (`create function … as $$ … $$`): not checked. A body that deletes or
  rewrites runs later, when something calls it.
- **Dynamic SQL** (`execute '…'`, `format(…)`) and statements built from strings, also inside a `do` block.
- **`update`**: a backfill is allowed; one that overwrites values old clients still read is not additive.
- **`create or replace`** of a function or view that changes what callers get, and **`alter policy`**,
  `grant`, `revoke` and `no force row level security`, which change who may read or write.
- **Statements that are additive in form and breaking in effect**: a new `not null` column without a default,
  a new `check` or `unique` constraint that existing rows or old clients violate, a changed default.
- **The `kind` line itself**: the test believes it. `contract` and `destructive` files are not pattern-checked
  at all; what they need is the `after`, `ruling` and `restore` lines and a person who read them.

## Rules the test cannot see

- The `-- apply:` line is for the reader and for the rollout file; no script checks it.
- A migration that was applied to production is never edited (the test database applies every file from an
  empty database on each run, which does not count). Write a new one. (`node tools/gloop/ledger.mjs --check` flags an edit once the ledger piece is installed.)
- Old app versions stay installed for months. A server change must work with the oldest version still in use:
  add, do not rename; a function that needs a new column must tolerate its absence until the migration is applied.
- Order in production: migration first, then the function that uses it. Write both steps in `ops/rollouts/`.
- Secrets never appear in a migration (for example a cron key). The owner stores them in the database vault by hand.
- There is no automatic rollback of a migration. The roll back of an additive migration is a new migration.
