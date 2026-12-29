### Backend (`backend/`)
- Migrations: `<14-digit version>_<name>.sql` with the `-- kind:` header; additive or expand-contract; destructive needs the owner's ruling and a restore plan. Rules: `backend/supabase/MIGRATIONS.md`. [enforced: backend/test/guards.test.mjs]
- Function logic lives in `handler.ts` (pure, tested in Node); `index.ts` only wires. No Node globals in edge code. [enforced: tools/gloop/backend-guards.mjs]
- Every env name a function reads is listed in its `secrets.json`. [enforced: backend/test/guards.test.mjs]
- A server change must keep the oldest app version in use working; say why in the migration's `-- old-clients:` line. [enforced: backend/test/guards.test.mjs]
- Deploys, secrets and production SQL run only through `node tools/gloop/go.mjs`, one go from the owner per step. Never `supabase link` in this repo. The hook catches the usual spellings of a direct call; it is a seat belt, not a lock. [enforced: tools/gloop/guard.mjs]
- A change across layers goes migration, then function, then client. [unenforced {{TODAY}}]
