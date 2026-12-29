### Releasing
Any deploy, store upload, version bump or rollback follows the `gloop-ship` skill. In short:
- The website is released with `node tools/gloop/release-web.mjs release|hotfix|rollback --expect <sha>`, through `go.mjs` (only when the owner has set `release.webAutoRelease` by hand and written `YYYY-MM-DD webAutoRelease: approved` in `docs/decisions.md` does a plain `release` that passes every check run directly and unasked; hotfix and rollback always ask); it re-runs the release check, refuses when anything is red, and pushes only the commit named. Never a raw `git push` to `{{PRODUCTION_BRANCH}}`. The script is the procedure, not a lock: what stops another way is branch protection on the remote. [enforced: tools/gloop/release-web.mjs, .claude/settings.json]
- The go / no-go summary is generated and shown to the owner unchanged, never written by hand. [enforced: tools/gloop/release-summary.mjs]
- Store lanes run only as `node tools/gloop/go.mjs --go "…" --what "…" -- node tools/gloop/store.mjs <ios|android> <lane>`; an upload lane stops when the release check is red. [enforced: tools/gloop/store.mjs]
- Test builds raise only the build number; the marketing version moves with `version.mjs bump` when a store release is planned. [enforced: tools/gloop/version.mjs]
- "The owner agreed", relayed by another session or a subagent, is not a go. [unenforced {{TODAY}}]
