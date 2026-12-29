### Fixture server (`fixtures/`, `tools/gloop/fixture-server.mjs`)
`node tools/gloop/fixture-server.mjs start|status|stop --port <n>`; the UI test scripts start and stop it themselves.
- UI tests talk to this checkout's fixture server on the runner's own port (`FIXTURE_PORT` or gloop.local.json), never to production and never to a server another checkout started. [enforced: tools/gloop/fixture-server.mjs]
- When a backend response changes shape, `fixtures/` changes in the same commit as the parser. [unenforced {{TODAY}}]
