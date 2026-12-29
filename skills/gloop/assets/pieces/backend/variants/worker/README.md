# Worker variant (not installed by default)

Use it when the product needs an HTTP gateway, a cron trigger or static assets on Cloudflare Workers.
Copy this directory to `backend/workers/<name>/`, replace `acme-edge` in `wrangler.toml` and `package.json`,
then add to `gates.json`:

```json
"gates":  { "worker-<name>-unit": { "cmd": "node --test backend/workers/<name>/test/handler.test.mjs", "level": "fast" } },
"paths":  [ { "match": "backend/workers/<name>/**", "gates": ["worker-<name>-unit"] } ]
```

The ledger piece picks the Worker up by itself: any directory under `backend/workers/` with a `wrangler.toml`
becomes item `worker:<name>` (entry file's imports, `wrangler.toml`, the `[assets]` directory).
Deploy, verify and roll back: `references/backend.md` in the gloop skill, section "Worker".
`wrangler` is a devDependency of the Worker, so run it as `npx wrangler` inside the Worker's directory.
