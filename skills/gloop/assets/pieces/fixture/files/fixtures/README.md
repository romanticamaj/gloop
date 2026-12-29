# fixtures

A small frozen copy of what the backend answers, served by `tools/gloop/fixture-server.mjs` at the
backend's own paths. UI tests on both platforms run against it, so they never depend on the network or on
production data.

- `v1/hello.json` answers `GET /v1/hello`. `v1/session.POST.json` would answer `POST /v1/session`.
- `_fixture.json` holds the backend's error bodies. Make them match the real backend exactly: the apps
  parse these.
- `_scenarios/<name>/` overlays the tree for one scenario (`maintenance` is the example).

Keep it small, but include on purpose: one case with a large volume (hundreds of rows, to catch screens that
render everything eagerly), one case outside the default category or filter, and one empty case.
When the backend's response shape changes, change the fixture in the same commit as the parser.
