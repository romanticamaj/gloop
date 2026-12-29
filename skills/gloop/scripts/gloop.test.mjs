// Protects: the installer contract other pieces build on. init/add are idempotent, seeds are never overwritten, upgrade replaces only unedited engine files, invalid pieces are refused with a clear reason.
// Scope: gloop.mjs against temp directories and temp copies of the pieces folder; no network, no commits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALLER = join(HERE, "gloop.mjs");
const REAL_PIECES = join(HERE, "..", "assets", "pieces");
const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "gloop-installer-"))); made.push(d); return d; };
const ENV = { ...process.env, GLOOP_LOCK_DIR: temp(), GLOOP_MIN_FREE_GB: "1" };   // the machine check must not depend on how full this disk is
delete ENV.GLOOP_PIECES_DIR; delete ENV.NODE_TEST_CONTEXT;

// A private pieces folder holding only core, so other writers' pieces in progress cannot affect these tests.
function pieces() {
  const dir = temp();
  cpSync(join(REAL_PIECES, "core"), join(dir, "core"), { recursive: true });
  return dir;
}
function ship(root, args, piecesDir) {
  const r = spawnSync("node", [INSTALLER, ...args], { cwd: root, encoding: "utf8", env: { ...ENV, GLOOP_PIECES_DIR: piecesDir } });
  return { code: r.status, out: r.stdout || "", err: r.stderr || "", all: `${r.stdout || ""}${r.stderr || ""}` };
}
const json = (root, rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const putJson = (file, value) => put(file, `${JSON.stringify(value, null, 2)}\n`);
function snapshot(root) {
  const out = {};
  const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.name === ".git") continue; const p = join(dir, e.name); if (e.isDirectory()) walk(p); else out[p.slice(root.length + 1)] = createHash("sha256").update(readFileSync(p)).digest("hex"); } };
  walk(root);
  return out;
}
function initialised(piecesDir = pieces()) {
  const root = temp();
  const r = ship(root, ["init", "--name", "Acme", "--slug", "acme", "--surfaces", "ios,web", "--set", "bundleId=com.example.acme"], piecesDir);
  assert.equal(r.code, 0, r.all);
  return { root, piecesDir };
}
function addPiece(piecesDir, name, piece, files = {}) {
  putJson(join(piecesDir, name, "piece.json"), { name, version: "0.1.0", summary: `${name} test piece`, trigger: "when a test needs it", files: [], ...piece });
  for (const [rel, text] of Object.entries(files)) put(join(piecesDir, name, rel), text);
}
function bumpCore(piecesDir, version, edit) {
  const file = join(piecesDir, "core", "piece.json");
  const piece = JSON.parse(readFileSync(file, "utf8"));
  piece.version = version;
  if (edit) edit(piece);
  putJson(file, piece);
}

test("init: config, untracked local file, git repo on the integration branch, core installed, nothing committed", () => {
  const { root } = initialised();
  const config = json(root, "gloop.config.json");
  assert.equal(config.name, "Acme");
  assert.equal(config.slug, "acme");
  assert.deepEqual(config.surfaces, ["ios", "web"]);
  assert.equal(config.bundleId, "com.example.acme");
  assert.deepEqual(config.branches, { integration: "dev", production: "main" });
  assert.deepEqual(config.pieces, { core: json(join(REAL_PIECES, "core"), "piece.json").version });
  for (const f of ["gloop.local.json", "gates.json", "AGENTS.md", "docs/setup.md", "docs/decisions.md", "docs/agent-rules.md", "ops/README.md", ".gitignore", ".gitattributes", ".claude/settings.json", "tools/gloop/check.mjs", "tools/gloop/guard.mjs", "tools/gloop/guarded.json", "tools/gloop/engine.lock.json", "tools/gloop/test/meta.test.mjs"]) assert.ok(existsSync(join(root, f)), `${f} exists`);
  const git = (...a) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
  assert.equal(git("symbolic-ref", "--short", "HEAD").stdout.trim(), "dev");
  assert.notEqual(git("rev-parse", "HEAD").status, 0, "init never commits");
  assert.equal(git("check-ignore", "-q", "gloop.local.json").status, 0);
  assert.equal(git("check-ignore", "-q", ".gloop/stamps/x.json").status, 0);
});

test("init: placeholders are filled in contents, engine files carry the header, modes are kept", () => {
  const { root } = initialised();
  const claude = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.match(claude, /^# Acme\n/);
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(claude + readFileSync(join(root, "docs/setup.md"), "utf8") + readFileSync(join(root, "docs/agent-rules.md"), "utf8")), "no placeholder is left");
  assert.match(claude, /A post-deploy check is red \| Stop and ask the owner\. It does not roll back by itself\./);
  assert.match(readFileSync(join(root, "tools/gloop/check.mjs"), "utf8").split("\n")[1], /^\/\/ gloop-engine core@\d+\.\d+\.\d+ — do not edit here; fix it in the gloop skill$/);
  assert.match(readFileSync(join(root, "tools/gloop/watch.sh"), "utf8").split("\n")[1], /^# gloop-engine core@/);
  assert.match(readFileSync(join(root, "tools/gloop/test/meta.test.mjs"), "utf8").split("\n")[0], /^\/\/ gloop-engine core@/);
  const settings = json(root, ".claude/settings.json");
  assert.equal(settings.autoMemoryDirectory, undefined, "nothing in the project's settings points outside the project");
  assert.ok(settings.permissions.ask.includes("Bash(git push * main)"));
  assert.ok(settings.permissions.deny.includes("Read(./.env)"));
  // The ask rules for go.mjs are the consent prompt itself; every other ask rule is also a guarded command.
  const goRules = ["Bash(node tools/gloop/go.mjs --go *)", "Bash(node ./tools/gloop/go.mjs --go *)", "Bash(node */tools/gloop/go.mjs --go *)"];
  assert.deepEqual(settings.permissions.ask.slice(0, 3), goRules);
  assert.deepEqual(json(root, "tools/gloop/guarded.json").patterns, settings.permissions.ask.filter((r) => !goRules.includes(r)));
  for (const rule of ["Read(./**/*.p12)", "Read(./**/*.pem)", "Read(./**/.dev.vars)", "Read(~/.playstore/**)", "Read(~/.acme/**)"]) assert.ok(settings.permissions.deny.includes(rule), rule);
  const ignore = readFileSync(join(root, ".gitignore"), "utf8").split("\n");
  for (const line of ["*.p12", "*.pem", ".dev.vars", "node_modules", "gloop.local.json"]) assert.ok(ignore.includes(line), `.gitignore: ${line}`);
  assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash|Edit|Write|MultiEdit|NotebookEdit");
  assert.equal(statSync(join(root, "tools/gloop/watch.sh")).mode & 0o777, statSync(join(REAL_PIECES, "core/files/tools/watch.sh")).mode & 0o777);
});

test("init refuses a non-empty directory and a second init; --force keeps existing files", () => {
  const piecesDir = pieces();
  const root = temp();
  put(join(root, "AGENTS.md"), "# My existing notes\n");
  put(join(root, ".gitignore"), "dist/\n");
  let r = ship(root, ["init", "--name", "Acme", "--slug", "acme"], piecesDir);
  assert.equal(r.code, 1);
  assert.match(r.err, /not empty/);
  assert.ok(!existsSync(join(root, "gloop.config.json")));
  r = ship(root, ["init", "--name", "Acme", "--slug", "acme", "--force"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /^# My existing notes\n/, "an existing file is a seed that already exists: untouched");
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /^dist\/\n# gloop: core\ngloop\.local\.json\n/);
  assert.equal(ship(root, ["init", "--name", "Acme", "--slug", "acme", "--force"], piecesDir).code, 1, "init runs once");
});

test("init: a folder that holds only what a skills installer or an agent left is a new project", () => {
  const piecesDir = pieces();
  const root = temp();
  put(join(root, ".agents", "skills", "gloop", "SKILL.md"), "---\nname: gloop\n---\n");
  put(join(root, "skills-lock.json"), "{}\n");
  put(join(root, ".claude", "settings.local.json"), "{}\n");
  const r = ship(root, ["init", "--name", "Acme", "--slug", "acme"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(join(root, "gloop.config.json")));
});

test("init rejects bad input with exit 2", () => {
  const piecesDir = pieces();
  assert.equal(ship(temp(), ["init", "--name", "Acme"], piecesDir).code, 2);
  assert.equal(ship(temp(), ["init", "--name", "Acme", "--slug", "Acme App"], piecesDir).code, 2);
  assert.equal(ship(temp(), ["init", "--name", "Acme", "--slug", "acme", "--surfaces", "ios,desktop"], piecesDir).code, 2);
  assert.equal(ship(temp(), ["init", "--name", "Acme", "--slug", "acme", "--yes"], piecesDir).code, 2);
  assert.equal(ship(temp(), ["install", "core"], piecesDir).code, 2);
});

test("the fresh project is green: its own check passes, then goes red when something is broken", () => {
  const { root } = initialised();
  const check = () => spawnSync("node", ["tools/gloop/check.mjs", "--all"], { cwd: root, encoding: "utf8", env: ENV });
  assert.equal(check().status, 0);
  appendFileSync(join(root, "AGENTS.md"), "\n- A rule nobody enforces.\n");
  assert.equal(check().status, 1);
});

test("add twice changes nothing", () => {
  const { root, piecesDir } = initialised();
  const before = snapshot(root);
  const r = ship(root, ["add", "core"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /already installed; nothing changed/);
  assert.deepEqual(snapshot(root), before);
});

test("add: copies engine and seed files with placeholders in names and contents, merges everything, records the version", () => {
  const { root, piecesDir } = initialised();
  addPiece(piecesDir, "demo", {
    requires: ["core"],
    files: [{ from: "files/run.sh", to: "tools/gloop/demo-run.sh", kind: "engine" }, { from: "files/app", to: "apps/{{APP_SLUG}}", kind: "seed" }],
    gates: { gates: { "demo-unit": { cmd: "bash tools/gloop/demo-run.sh", level: "fast", locks: ["machine-heavy-build"] } }, paths: [{ match: "apps/**", gates: ["demo-unit"] }, { match: "docs/**", gates: ["demo-unit"] }], always: [] },
    config: { demo: { threshold: 5 }, branches: { integration: "should-not-win" } },
    local: { keys: ["dockerContext"], allocate: { demoPort: { type: "port" } } },
    permissions: { ask: ["Bash(demo deploy *)"], deny: ["Read(./secrets/**)"] },
    settings: { env: { DEMO: "{{APP_SLUG}}" } },
    gitignore: ["build/"],
    agentsMd: "files/AGENTS.snippet.md",
    ownerSteps: [{ id: "demo-account", text: "Create the demo account for {{APP_NAME}}.", why: "Only the owner can.", leadTime: "2 days", irreversible: true, verify: null }],
    after: ["bash tools/gloop/demo-run.sh"],
  }, {
    "files/run.sh": "#!/usr/bin/env bash\n# gloop-engine\necho \"{{APP_NAME}} stays literal in engine files\"\n",
    "files/app/{{APP_NAME}}Kit/{{APP_NAME}}.txt": "bundle {{BUNDLE_ID}} for {{APP_NAME}}\n",
    "files/app/logo.bin": "\u0000{{APP_NAME}}",
    "files/AGENTS.snippet.md": "### demo\n- Demo runs through its gate. [enforced: tools/gloop/demo-run.sh]\n",
  });
  const r = ship(root, ["add", "demo"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.equal(readFileSync(join(root, "apps/acme/AcmeKit/Acme.txt"), "utf8"), "bundle com.example.acme for Acme\n");
  assert.equal(readFileSync(join(root, "apps/acme/logo.bin"), "utf8"), "\u0000{{APP_NAME}}", "binary files are copied untouched");
  const engine = readFileSync(join(root, "tools/gloop/demo-run.sh"), "utf8");
  assert.match(engine, /^#!\/usr\/bin\/env bash\n# gloop-engine demo@0\.1\.0 — do not edit here/);
  assert.match(engine, /\{\{APP_NAME\}\} stays literal/);
  const gates = json(root, "gates.json");
  assert.deepEqual(gates.gates["demo-unit"].locks, ["machine-heavy-build"]);
  assert.deepEqual(gates.paths.find((p) => p.match === "docs/**").gates, ["demo-unit"], "a rule for an existing match gains the gate");
  assert.ok(gates.gates.meta && gates.always.includes("meta"));
  const config = json(root, "gloop.config.json");
  assert.equal(config.demo.threshold, 5);
  assert.equal(config.branches.integration, "dev", "existing config keys win");
  assert.equal(config.pieces.demo, "0.1.0");
  const settings = json(root, ".claude/settings.json");
  assert.ok(settings.permissions.ask.includes("Bash(demo deploy *)") && settings.permissions.ask.includes("Bash(fastlane *)"));
  assert.ok(settings.permissions.deny.includes("Read(./secrets/**)"));
  assert.equal(settings.env.DEMO, "acme");
  assert.equal(settings.hooks.PreToolUse.length, 2, "the two hook entries of core (Bash and the editing tools; connector tools), not doubled by add");
  assert.ok(json(root, "tools/gloop/guarded.json").patterns.includes("Bash(demo deploy *)"));
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /# gloop: demo\nbuild\/\n/);
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /<!-- gloop:pieces:start -->\n<!-- piece:demo -->\n### demo\n- Demo runs through its gate\. \[enforced: tools\/gloop\/demo-run\.sh\]\n<!-- \/piece:demo -->\n<!-- gloop:pieces:end -->/);
  assert.match(readFileSync(join(root, "docs/setup.md"), "utf8"), /- \[ \] `demo-account` \(demo\) Create the demo account for Acme\. · why: Only the owner can\. · lead time: 2 days · IRREVERSIBLE/);
  const skillDir = join(dirname(INSTALLER), "..");
  assert.deepEqual(json(root, "gloop.local.json"), { gloopSkill: skillDir, dockerContext: null, demoPort: null }, "the keys to fill, and where the skill is on this machine");
  assert.equal(spawnSync("node", ["tools/gloop/conf.mjs", "get", "--local", "gloopSkill"], { cwd: root, encoding: "utf8", env: ENV }).stdout.trim(), skillDir);
  assert.ok(existsSync(join(skillDir, "scripts", "gloop.mjs")));
  const lock = json(root, "tools/gloop/engine.lock.json");
  assert.deepEqual(Object.keys(lock.pieces.demo.files), ["tools/gloop/demo-run.sh"]);
  assert.deepEqual(lock.pieces.demo.localKeys, ["dockerContext"]);
  assert.match(r.out, /gloop\.local\.json still needs: dockerContext, demoPort/);
  assert.match(r.out, /doctor\.mjs --allocate/);
  assert.match(r.out, /prove it works:\n\s+bash tools\/gloop\/demo-run\.sh/);

  // Second add: nothing changes, and a seed the project edited is not overwritten.
  appendFileSync(join(root, "apps/acme/AcmeKit/Acme.txt"), "project edit\n");
  const before = snapshot(root);
  const again = ship(root, ["add", "demo"], piecesDir);
  assert.equal(again.code, 0, again.all);
  assert.deepEqual(snapshot(root), before);
  // The project's meta gate still passes with the new piece.
  const meta = spawnSync("bash", ["-c", "node --test tools/gloop/test/*.test.mjs"], { cwd: root, encoding: "utf8", env: ENV });
  assert.equal(meta.status, 0, meta.stdout);
});

test("add: requires are installed first; a missing placeholder value stops before anything is written", () => {
  const { root, piecesDir } = initialised();
  addPiece(piecesDir, "base", { files: [{ from: "files/a.txt", to: "base/a.txt", kind: "seed" }] }, { "files/a.txt": "a\n" });
  addPiece(piecesDir, "top", { requires: ["base"], files: [{ from: "files/b.txt", to: "top/b.txt", kind: "seed" }, { from: "files/c.txt", to: "top/c.txt", kind: "seed" }] }, { "files/b.txt": "fine\n", "files/c.txt": "package {{ANDROID_PACKAGE}}\n" });
  let r = ship(root, ["add", "top"], piecesDir);
  assert.equal(r.code, 1);
  assert.match(r.err, /needs values that are not set: \{\{ANDROID_PACKAGE\}\}\nSet them with: --set androidPackage=<value>/);
  assert.ok(existsSync(join(root, "base/a.txt")), "the required piece was installed");
  assert.ok(!existsSync(join(root, "top/b.txt")), "nothing of the refused piece was written");
  assert.equal(json(root, "gloop.config.json").pieces.top, undefined);
  r = ship(root, ["add", "top", "--set", "androidPackage=com.example.acme"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.equal(readFileSync(join(root, "top/c.txt"), "utf8"), "package com.example.acme\n");
  assert.equal(ship(root, ["add", "ghost"], piecesDir).code, 1);
  assert.equal(ship(root, ["add"], piecesDir).code, 2);
  assert.equal(ship(temp(), ["add", "core"], piecesDir).code, 1, "add needs an initialised project");
});

test("validate and add refuse an invalid piece.json and say exactly what is wrong", () => {
  const { root, piecesDir } = initialised();
  addPiece(piecesDir, "broken", {
    name: "other-name", version: "1.0", platform: "windows", colour: "red",
    files: [{ from: "files/missing.sh", to: "x.sh", kind: "engine" }, { from: "files/ok.txt", to: "../escape.txt", kind: "copy" }, { from: "files/plain.mjs", to: "tools/gloop/plain.mjs", kind: "engine" }],
    gates: { gates: { g: { level: "slow" } }, paths: [{ match: "x/**" }] },
    local: { allocate: { p: { type: "socket" } } },
    permissions: { ask: ["fastlane *"], maybe: [] },
    agentsMd: "files/snippet.md",
    ownerSteps: [{ id: "Bad Id", text: "x" }],
  }, { "files/ok.txt": "x", "files/plain.mjs": "console.log(1);\n", "files/snippet.md": `${"line\n".repeat(16)}- a rule without a tag\n` });
  const r = ship(root, ["validate", "broken"], piecesDir);
  assert.equal(r.code, 2);
  for (const expected of [/name: "other-name" must equal its folder name "broken"/, /version: "1\.0" must be MAJOR\.MINOR\.PATCH/, /platform: "any" or "macos"/, /colour: unknown key/, /files\[0\]\.from: files\/missing\.sh does not exist/, /files\[1\]\.to: a path inside the project/, /files\[1\]\.kind: "engine" or "seed"/, /gates\.gates\.g\.cmd: required/, /gates\.gates\.g\.level/, /gates\.paths\[0\]/, /local\.allocate\.p\.type/, /permissions\.ask: an array of rules such as/, /permissions\.maybe: unknown key/, /agentsMd: 17 lines; the limit is 15/, /agentsMd line 17: a rule line ends with/, /ownerSteps\[0\]\.id/, /ownerSteps\[0\]\.why: required/, /ownerSteps\[0\]\.irreversible/, /ownerSteps\[0\]\.verify/]) assert.match(r.out, expected);
  const add = ship(root, ["add", "broken"], piecesDir);
  assert.equal(add.code, 2);
  assert.match(add.err, /piece broken is invalid/);
  addPiece(piecesDir, "noheader", { files: [{ from: "files/plain.mjs", to: "tools/gloop/plain.mjs", kind: "engine" }] }, { "files/plain.mjs": "console.log(1);\n" });
  assert.match(ship(root, ["validate", "noheader"], piecesDir).out, /engine file files\/plain\.mjs needs a comment containing "gloop-engine"/);
  addPiece(piecesDir, "runs-things", { ownerSteps: [{ id: "a", text: "t", why: "w", leadTime: "l", irreversible: false, verify: "bash scripts/create-device.sh" }, { id: "b", text: "t", why: "w", leadTime: "l", irreversible: false, verify: "test -f x && rm x" }, { id: "c", text: "t", why: "w", leadTime: "l", irreversible: false, verify: "test -f ~/.{{APP_SLUG}}/key.properties" }] });
  const verify = ship(root, ["validate", "runs-things"], piecesDir);
  assert.equal(verify.code, 2);
  assert.match(verify.out, /ownerSteps\[0\]\.verify \(a\): `bash scripts\/create-device\.sh` is not on the read-only list \(the allowed forms are listed in references\/pieces\.md/);
  assert.match(verify.out, /ownerSteps\[1\]\.verify \(b\): contains "&"/);
  assert.ok(!/ownerSteps\[2\]/.test(verify.out), "a placeholder in an allowed command is fine");
  assert.equal(ship(root, ["add", "runs-things"], piecesDir).code, 2);
  assert.match(ship(root, ["validate", "core"], piecesDir).out, /core@\d+\.\d+\.\d+: ok/);
});

test("list shows every piece with its version, installed state and trigger", () => {
  const { root, piecesDir } = initialised();
  addPiece(piecesDir, "nightly", { trigger: "PR-time gates are path-selected", platform: "macos", requires: ["core"] });
  const r = ship(root, ["list"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /core@\d+\.\d+\.\d+ {2}\[installed \d+\.\d+\.\d+\]\n.*\n {4}trigger: day 0/);
  assert.match(r.out, /nightly@0\.1\.0 {2}\[not installed\] {2}\(macOS\)\n {4}nightly test piece\n {4}trigger: PR-time gates are path-selected\n {4}requires: core/);
  bumpCore(piecesDir, "9.0.0");
  assert.match(ship(root, ["list"], piecesDir).out, /core@9\.0\.0 {2}\[installed \d+\.\d+\.\d+, upgrade available\]/);
});

test("upgrade: replaces engine files, removes dropped ones, never touches seeds, prints changed seed content", () => {
  const { root, piecesDir } = initialised();
  assert.match(ship(root, ["upgrade"], piecesDir).out, /core@\d+\.\d+\.\d+: up to date\nnothing to upgrade/);
  appendFileSync(join(root, "AGENTS.md"), "\nProject paragraph.\n");
  const agentsBefore = readFileSync(join(root, "AGENTS.md"), "utf8");
  appendFileSync(join(piecesDir, "core/files/tools/stamp.mjs"), "\n// improved in the skill\n");
  appendFileSync(join(piecesDir, "core/files/docs/agent-rules.md"), "\n## New section from the skill\n");
  rmSync(join(piecesDir, "core/files/tools/sweep-stale.sh"));
  put(join(piecesDir, "core/files/tools/new-tool.mjs"), "// gloop-engine\nconsole.log('new');\n");
  bumpCore(piecesDir, "9.0.0", (p) => { p.gates.gates.extra = { cmd: "true", level: "fast" }; p.permissions.ask.push("Bash(newcli publish *)"); });

  const before = snapshot(root);
  const dry = ship(root, ["upgrade", "--dry-run"], piecesDir);
  assert.equal(dry.code, 0, dry.all);
  assert.match(dry.out, /engine {2}~ tools\/gloop\/stamp\.mjs/);
  assert.match(dry.out, /engine {2}\+ tools\/gloop\/new-tool\.mjs/);
  assert.match(dry.out, /engine {2}- tools\/gloop\/sweep-stale\.sh/);
  assert.deepEqual(snapshot(root), before, "--dry-run writes nothing");

  const r = ship(root, ["upgrade"], piecesDir);
  assert.equal(r.code, 0, r.all);
  const stamp = readFileSync(join(root, "tools/gloop/stamp.mjs"), "utf8");
  assert.match(stamp, /gloop-engine core@9\.0\.0/);
  assert.match(stamp, /improved in the skill/);
  assert.ok(existsSync(join(root, "tools/gloop/new-tool.mjs")));
  assert.ok(!existsSync(join(root, "tools/gloop/sweep-stale.sh")));
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), agentsBefore, "a seed file is never touched");
  assert.ok(!readFileSync(join(root, "docs/agent-rules.md"), "utf8").includes("New section from the skill"));
  assert.match(r.out, /seed {4}= docs\/agent-rules\.md is yours and was not touched[\s\S]*\+## New section from the skill/);
  assert.ok(!/seed {4}= AGENTS\.md/.test(r.out), "an unchanged seed template is not mentioned");
  assert.equal(json(root, "gloop.config.json").pieces.core, "9.0.0");
  assert.equal(json(root, "tools/gloop/engine.lock.json").pieces.core.version, "9.0.0");
  assert.ok(json(root, "gates.json").gates.extra);
  assert.ok(json(root, "tools/gloop/guarded.json").patterns.includes("Bash(newcli publish *)"));
  assert.match(ship(root, ["upgrade"], piecesDir).out, /core@9\.0\.0: up to date/);
});

test("upgrade refuses when an engine file was edited in the project, shows the diff and changes nothing", () => {
  const { root, piecesDir } = initialised();
  appendFileSync(join(root, "tools/gloop/check.mjs"), "\n// a local hotfix\n");
  appendFileSync(join(piecesDir, "core/files/tools/stamp.mjs"), "\n// improved in the skill\n");
  bumpCore(piecesDir, "9.0.0");
  const before = snapshot(root);
  const r = ship(root, ["upgrade"], piecesDir);
  assert.equal(r.code, 1);
  assert.match(r.out, /REFUSED\. These engine files were edited in the project/);
  assert.match(r.out, /--- tools\/gloop\/check\.mjs: yours \(-\) against the piece \(\+\)/);
  assert.match(r.out, /-\/\/ a local hotfix/);
  assert.deepEqual(snapshot(root), before);
  // Restoring the file makes the same upgrade go through.
  const original = readFileSync(join(root, "tools/gloop/check.mjs"), "utf8").replace("\n// a local hotfix\n", "");
  writeFileSync(join(root, "tools/gloop/check.mjs"), original);
  assert.equal(ship(root, ["upgrade"], piecesDir).code, 0);
  assert.equal(ship(root, ["upgrade", "core"], piecesDir).code, 2);
  assert.equal(ship(root, ["upgrade", "--force"], piecesDir).code, 2);
});

test("add on an older installed version points to upgrade instead of mixing versions", () => {
  const { root, piecesDir } = initialised();
  bumpCore(piecesDir, "9.0.0");
  const before = snapshot(root);
  const r = ship(root, ["add", "core"], piecesDir);
  assert.equal(r.code, 0);
  assert.match(r.out, /is installed and the skill has 9\.0\.0\. Run: upgrade/);
  assert.deepEqual(snapshot(root), before);
});

test("doctor runs before init (machine check) and inside a project", () => {
  const piecesDir = pieces();
  const bare = ship(temp(), ["doctor"], piecesDir);
  assert.match(bare.out, /git: git version/);
  assert.match(bare.out, /gloop\.local\.json is missing/);
  const { root } = initialised(piecesDir);
  assert.equal(ship(root, ["doctor"], piecesDir).code, 0);
  assert.equal(ship(root, ["doctor", "--bogus"], piecesDir).code, 2);
});

test("the shipped pieces are valid and hold no private material", () => {
  const { piece } = { piece: JSON.parse(readFileSync(join(REAL_PIECES, "core", "piece.json"), "utf8")) };
  assert.equal(ship(temp(), ["validate", "core"], REAL_PIECES).code, 0);
  assert.equal(piece.name, "core");
  const home = new RegExp(`/${"Users"}/[a-z]|/${"home"}/[a-z]`);
  const ip = /\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?:\.\d{1,3})?\b/;
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const bad = [];
  for (const file of [...walk(join(REAL_PIECES, "core")), INSTALLER, join(HERE, "..", "references", "pieces.md")].filter((f) => existsSync(f))) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => { if (home.test(line) || ip.test(line)) bad.push(`${file}:${i + 1}`); });
  }
  assert.deepEqual(bad, []);
});

// ── hostile input (a cloned repository's config and lock are input, not trusted text) ──────────────────────
test("init and --set refuse a slug, name, key or value that could leave its place in a path, a script or a config file", () => {
  const dir = pieces();
  for (const slug of ["../x", "a b", "Acme", "x;rm", "a\nb", "-x", "a/b", "a.b", "x".repeat(64), "1abc", ""]) {
    const root = temp();
    const r = ship(root, ["init", "--name", "Acme", "--slug", slug], dir);
    assert.equal(r.code, 2, `slug accepted: ${JSON.stringify(slug)}`);
    assert.deepEqual(readdirSync(root), [], "nothing was written");
  }
  for (const name of ["Acme\nevil: true", "Acme'; rm -rf ~; '", 'Acme"', "Acme $(id)", "Acme `id`", "A".repeat(61), " Acme", "Acme\\"]) {
    const root = temp();
    assert.equal(ship(root, ["init", "--name", name, "--slug", "acme"], dir).code, 2, `name accepted: ${JSON.stringify(name)}`);
    assert.deepEqual(readdirSync(root), []);
  }
  for (const set of ["__proto__.polluted=1", "constructor.prototype.polluted=1", "a.__proto__.b=1", "slug=other", "pieces.core=9.9.9", "placeholders.bundleId=false", "a b=1", "a/b=1", "=x", "bundleId=com.example.x\nextra: 1", "bundleId=$(id)", "bundleId=`id`",
    "bundleId=com.example.x'; echo", "bundleId=not a bundle id", "androidPackage=com..x", "web.url=https://x.example/\"}", "branches.production=main; rm -rf", "branches.production=-x", "note=" + "x".repeat(201)]) {
    const root = temp();
    const r = ship(root, ["init", "--name", "Acme", "--slug", "acme", "--set", set], dir);
    assert.equal(r.code, 2, `--set accepted: ${JSON.stringify(set)}`);
    assert.deepEqual(readdirSync(root), []);
  }
  assert.equal({}.polluted, undefined);
  // A config that came with a clone is checked before any piece is rendered with it.
  const { root, piecesDir } = initialised(dir);
  addPiece(piecesDir, "demo", { files: [{ from: "files/x.txt", to: "x-{{APP_SLUG}}.txt", kind: "seed" }] }, { "files/x.txt": "{{APP_NAME}}\n" });
  const config = json(root, "gloop.config.json");
  for (const bad of [{ slug: "../../outside" }, { slug: "a b" }, { name: "Acme\n- [ ] injected" }, { branches: { integration: "dev", production: "main --force" } }]) {
    putJson(join(root, "gloop.config.json"), { ...config, ...bad });
    const r = ship(root, ["add", "demo"], piecesDir);
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.match(r.err, /gloop\.config\.json: .* is not usable/);
  }
});

test("a piece cannot write outside the project, and upgrade deletes only engine files this installer wrote inside it", () => {
  const { root, piecesDir } = initialised();
  const outside = join(dirname(root), `victim-${process.pid}.txt`);
  made.push(outside);
  for (const to of ["../" + outside.split("/").pop(), outside, "docs/../../" + outside.split("/").pop(), "{{BUNDLE_ID}}/../../../x.txt"]) {
    addPiece(piecesDir, "escape", { files: [{ from: "files/x.txt", to, kind: "seed" }] }, { "files/x.txt": "x\n" });
    const r = ship(root, ["add", "escape"], piecesDir);
    assert.notEqual(r.code, 0, `accepted: ${to}`);
    assert.ok(!existsSync(outside), `wrote outside the project: ${to}`);
  }
  rmSync(join(piecesDir, "escape"), { recursive: true });
  // The lock is a file in the repository. What it lists is deleted only when it is inside the project and
  // carries this piece's engine header.
  writeFileSync(outside, "keep me\n");
  put(join(root, "docs", "mine.md"), "my own notes\n");
  put(join(root, "tools", "gloop", "dropped.mjs"), "// gloop-engine core@0.0.1 (do not edit here)\n");
  const lock = json(root, "tools/gloop/engine.lock.json");
  const sum = (text) => createHash("sha256").update(text).digest("hex");
  lock.pieces.core.files[`../${outside.split("/").pop()}`] = sum("keep me\n");
  lock.pieces.core.files[outside] = sum("keep me\n");
  lock.pieces.core.files["docs/mine.md"] = sum("my own notes\n");
  lock.pieces.core.files["tools/gloop/dropped.mjs"] = sum("// gloop-engine core@0.0.1 (do not edit here)\n");
  putJson(join(root, "tools/gloop/engine.lock.json"), lock);
  bumpCore(piecesDir, "9.9.9");
  const r = ship(root, ["upgrade"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.equal(readFileSync(outside, "utf8"), "keep me\n", "a path outside the project named by the lock was deleted");
  assert.equal(readFileSync(join(root, "docs", "mine.md"), "utf8"), "my own notes\n", "a file without the engine header was deleted");
  assert.ok(!existsSync(join(root, "tools", "gloop", "dropped.mjs")), "a dropped engine file is removed");
  // A lock that is not the expected shape is not followed anywhere.
  putJson(join(root, "tools/gloop/engine.lock.json"), { pieces: { core: { version: "0.0.1", files: "not an object", seeds: ["../x"] }, "../evil": { files: { [outside]: "x" } } } });
  bumpCore(piecesDir, "9.9.10");
  ship(root, ["upgrade"], piecesDir);
  assert.equal(readFileSync(outside, "utf8"), "keep me\n");
});

test("GLOOP_PIECES_DIR is announced loudly, so a session cannot be pointed at other pieces unnoticed", () => {
  const { root, piecesDir } = initialised();
  assert.match(ship(root, ["list"], piecesDir).err, /PIECES COME FROM .* \(GLOOP_PIECES_DIR is set\), not from this skill/);
  const plain = spawnSync("node", [INSTALLER, "list"], { cwd: root, encoding: "utf8", env: ENV });
  assert.ok(!/PIECES COME FROM/.test(plain.stderr));
});

// ── the keys pieces declare ─────────────────────────────────────────────────────────────────────────────────
test("defaults: a placeholder value is written with a mark, conf.mjs final refuses it, and `set` replaces it where it was written", () => {
  const { root, piecesDir } = initialised();
  addPiece(piecesDir, "app", {
    defaults: { androidPackage: { value: "com.example.{{APP_SLUG_COMPACT}}", placeholder: true }, bundleId: { value: "com.example.other", placeholder: true }, webTitle: { value: "{{APP_NAME}}" } },
    files: [{ from: "files/build.txt", to: "apps/android/build.txt", kind: "seed" }],
    ownerSteps: [{ id: "app-package", text: "Choose the package name ({{ANDROID_PACKAGE}} is a placeholder).", why: "It cannot change after the first upload.", leadTime: "minutes", irreversible: true, verify: "node tools/gloop/conf.mjs final androidPackage" }],
  }, { "files/build.txt": "applicationId = {{ANDROID_PACKAGE}}\nother = com.example.acmeplus\n" });
  let r = ship(root, ["add", "app"], piecesDir);
  assert.equal(r.code, 0, r.all);
  let config = json(root, "gloop.config.json");
  assert.equal(config.androidPackage, "com.example.acme");
  assert.equal(config.webTitle, "Acme");
  assert.deepEqual(config.placeholders, { androidPackage: true });
  assert.equal(config.bundleId, "com.example.acme", "a value the owner already gave is kept, without a mark");
  const conf = (...args) => spawnSync("node", [join(root, "tools/gloop/conf.mjs"), ...args], { cwd: root, encoding: "utf8" });
  assert.equal(conf("get", "androidPackage").stdout.trim(), "com.example.acme");
  const final = conf("final", "androidPackage");
  assert.equal(final.status, 1);
  assert.match(final.stderr, /androidPackage is still the placeholder \(com\.example\.acme\).*gloop\.mjs set androidPackage=<value>/s);
  assert.equal(conf("final", "bundleId").status, 0);
  assert.equal(conf("final", "--local", "x").status, 2);
  r = ship(root, ["set", "androidPackage=com.acme.app"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /androidPackage: com\.example\.acme → com\.acme\.app\n {2}apps\/android\/build\.txt: 1 occurrence\(s\) replaced/);
  assert.equal(readFileSync(join(root, "apps/android/build.txt"), "utf8"), "applicationId = com.acme.app\nother = com.example.acmeplus\n", "only the whole value is replaced");
  assert.match(readFileSync(join(root, "docs/setup.md"), "utf8"), /com\.acme\.app is a placeholder/);
  config = json(root, "gloop.config.json");
  assert.equal(config.androidPackage, "com.acme.app");
  assert.deepEqual(config.placeholders, {});
  assert.equal(conf("final", "androidPackage").status, 0);
  for (const bad of [["set"], ["set", "androidPackage"], ["set", "slug=other"], ["set", "androidPackage=bad value"], ["set", "name=Other"], ["set", "branches.production=live"], ["set", "__proto__.x=1"]]) assert.notEqual(ship(root, bad, piecesDir).code, 0, bad.join(" "));
  assert.equal(json(root, "gloop.config.json").androidPackage, "com.acme.app");
});

test("tools, local key shapes, read-only pairs and guard rules are validated, recorded in the lock and reach doctor, setup and the guard", () => {
  const { root, piecesDir } = initialised();
  const base = { files: [{ from: "files/dbtool.sh", to: "tools/gloop/dbtool.sh", kind: "engine" }] };
  const files = { "files/dbtool.sh": "#!/usr/bin/env bash\n# gloop-engine\necho ok\n" };
  for (const [what, extra] of [
    ["a check that would run a file", { tools: [{ name: "bash", check: "bash x --version", why: "y" }] }],
    ["a check with a path", { tools: [{ name: "x", check: "./x --version", why: "y" }] }],
    ["a tool without a reason", { tools: [{ name: "x", check: "x --version" }] }],
    ["an unknown shape", { local: { keys: [{ key: "dbHost", shape: "anything" }] } }],
    ["a key that is not a name", { local: { keys: [{ key: "db host", shape: "host" }] } }],
    ["a pair for a script the piece does not install", { readOnly: ["other.sh status"] }],
    ["a pair with a path", { readOnly: ["../dbtool.sh status"] }],
    ["a pair that is not text", { readOnly: [7] }],
    ["a verify that runs an undeclared engine script", { ownerSteps: [{ id: "s", text: "t", why: "w", leadTime: "minutes", irreversible: false, verify: "bash tools/gloop/dbtool.sh status" }] }],
    ["a guard rule without a tool", { guard: { rules: [{ sub: ["deploy"] }] } }],
    ["a guard host that is not a host", { guard: { hosts: ["https://x/y z"] } }],
    ["a default for a reserved key", { defaults: { slug: { value: "x" } } }],
    ["a default for a nested key", { defaults: { "web.title": { value: "x" } } }],
  ]) {
    addPiece(piecesDir, "db", { ...base, ...extra }, files);
    const r = ship(root, ["validate", "db"], piecesDir);
    assert.notEqual(r.code, 0, `accepted: ${what}`);
  }
  addPiece(piecesDir, "db", { ...base,
    tools: [{ name: "gloop-dbctl", check: "gloop-dbctl --version", why: "applies test migrations", install: "see docs", optional: true }],
    local: { keys: [{ key: "dbHost", shape: "host", why: "where the test database listens", step: "db-host" }, { key: "dbKeyPath", shape: "path", optional: true }, "plainKey"] },
    readOnly: ["dbtool.sh status"],
    guard: { rules: [{ tool: "gloop-dbctl", sub: ["apply"] }, { script: "dbtool.sh", sub: ["apply"] }], hosts: ["db-admin.example.test"] },
    permissions: { ask: ["Bash(gloop-dbctl migrate *)"] },
    ownerSteps: [{ id: "db-host", text: "Say where the test database listens.", why: "Only the owner knows the machine.", leadTime: "minutes", irreversible: false, verify: "bash tools/gloop/dbtool.sh status" }],
  }, files);
  assert.equal(ship(root, ["validate", "db"], piecesDir).code, 0, ship(root, ["validate", "db"], piecesDir).all);
  const r = ship(root, ["add", "db"], piecesDir);
  assert.equal(r.code, 0, r.all);
  const entry = json(root, "tools/gloop/engine.lock.json").pieces.db;
  assert.deepEqual(entry.localKeys, ["dbHost", "plainKey"]);
  assert.deepEqual(entry.localSpecs.dbHost, { shape: "host", why: "where the test database listens", step: "db-host" });
  assert.equal(entry.localSpecs.dbKeyPath.optional, true);
  assert.deepEqual(entry.readOnly, ["dbtool.sh status"]);
  assert.equal(entry.tools[0].name, "gloop-dbctl");
  const { gloopSkill, ...localKeys } = json(root, "gloop.local.json");
  assert.deepEqual(localKeys, { dbHost: null, dbKeyPath: null, plainKey: null });
  assert.equal(typeof gloopSkill, "string");
  const guarded = json(root, "tools/gloop/guarded.json");
  assert.ok(guarded.patterns.includes("Bash(gloop-dbctl migrate *)"));
  assert.ok(!guarded.patterns.some((x) => x.includes("go.mjs")));
  assert.deepEqual(guarded.rules, [{ tool: "gloop-dbctl", sub: ["apply"] }, { script: "dbtool.sh", sub: ["apply"] }]);
  assert.deepEqual(guarded.hosts, ["db-admin.example.test"]);
  const tool = (script, ...args) => spawnSync(script.endsWith(".sh") ? "bash" : "node", [join(root, "tools/gloop", script), ...args], { cwd: root, encoding: "utf8", env: ENV });
  const guard = (command) => tool("guard.mjs", "--check", command).status;
  assert.deepEqual(["gloop-dbctl apply 001", "gloop-dbctl migrate up", "bash tools/gloop/dbtool.sh apply", "curl -X POST https://db-admin.example.test/x", "gloop-dbctl status", "bash tools/gloop/dbtool.sh status"].map(guard), [2, 2, 2, 2, 0, 0]);
  const doctor = tool("doctor.mjs").stdout;
  assert.match(doctor, /warn\s+gloop-dbctl \(db\): not found \(optional\) · needed for: applies test migrations · install: see docs/);
  assert.match(doctor, /FAIL\s+dbHost: missing \(piece db\) · add it to gloop\.local\.json · where the test database listens · owner step db-host/);
  assert.match(doctor, /-\s+dbKeyPath: not set \(optional, piece db\)/);
  const verify = tool("setup.mjs", "pending", "--verify");
  assert.match(verify.stderr, /running \(db-host\): bash tools\/gloop\/dbtool\.sh status/);
  assert.match(verify.stdout, /VERIFIED, not yet marked done {2}db-host/);
});

test("policy keys are never set by a command: release.webAutoRelease, release.closedTracks, guard.* and, after init, branches.*", () => {
  const { root, piecesDir } = initialised();
  const before = readFileSync(join(root, "gloop.config.json"), "utf8");
  for (const key of ["release.webAutoRelease=true", "release.closedTracks=production", "guard.localHosts=203.0.113.9", "guard.providers=none", "guard=x", "release=x", "branches.production=live", "branches.integration=main"]) {
    const r = ship(root, ["set", key], piecesDir);
    assert.equal(r.code, 1, `set ${key}`);
    assert.match(r.err, /the consent gate reads this key as policy, so the installer does not set it: the owner edits gloop\.config\.json by hand/);
  }
  addPiece(piecesDir, "demo", { files: [{ from: "files/x.txt", to: "x.txt", kind: "seed" }] }, { "files/x.txt": "x\n" });
  for (const key of ["release.webAutoRelease=true", "guard.hosts=x", "branches.production=live"]) assert.equal(ship(root, ["add", "demo", "--set", key], piecesDir).code, 2, `add --set ${key}`);
  assert.equal(readFileSync(join(root, "gloop.config.json"), "utf8"), before, "nothing was written");
  // At init the branch names are a choice like the slug; the release switch and the guard's exemptions are not.
  const dir = pieces();
  let fresh = temp();
  assert.equal(ship(fresh, ["init", "--name", "Acme", "--slug", "acme", "--set", "branches.production=live"], dir).code, 0);
  assert.equal(json(fresh, "gloop.config.json").branches.production, "live");
  for (const key of ["release.webAutoRelease=true", "guard.localHosts=x"]) { fresh = temp(); assert.equal(ship(fresh, ["init", "--name", "Acme", "--slug", "acme", "--set", key], dir).code, 2, `init --set ${key}`); assert.deepEqual(readdirSync(fresh), []); }
  // An ordinary key still works.
  assert.equal(ship(root, ["set", "web.url=https://acme.example"], piecesDir).code, 0);
});

test("the guard's list gets the pieces' providers and the new rule fields, and the settings route connector tools to the hook", () => {
  const { root, piecesDir } = initialised();
  assert.deepEqual(json(root, "tools/gloop/guarded.json").providers, ["supabase", "vercel", "cloudflare", "firebase", "netlify"]);
  assert.deepEqual(json(root, ".claude/settings.json").hooks.PreToolUse.map((h) => h.matcher), ["Bash|Edit|Write|MultiEdit|NotebookEdit", "mcp__.*"]);
  const base = { files: [{ from: "files/x.txt", to: "x.txt", kind: "seed" }] };
  for (const [what, guard] of [["a provider that is not a word", { providers: ["Render Cloud"] }], ["a rule field that does not exist", { rules: [{ tool: "x", always: true }] }], ["anyWord that is not a list", { rules: [{ tool: "x", anyWord: "publish*" }] }]]) {
    addPiece(piecesDir, "host", { ...base, guard }, { "files/x.txt": "x\n" });
    assert.notEqual(ship(root, ["validate", "host"], piecesDir).code, 0, `accepted: ${what}`);
  }
  addPiece(piecesDir, "host", { ...base, guard: { providers: ["render"], rules: [{ tool: "gradlew", anyWord: ["upload*"] }, { tool: "hostctl", sub: ["deploy"], notFlag: ["--dry-run"] }] } }, { "files/x.txt": "x\n" });
  assert.equal(ship(root, ["add", "host"], piecesDir).code, 0);
  const guarded = json(root, "tools/gloop/guarded.json");
  assert.ok(guarded.providers.includes("render"));
  const hook = (input) => spawnSync("node", [join(root, "tools/gloop/guard.mjs")], { cwd: root, encoding: "utf8", env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", cwd: root, ...input }) }).status;
  assert.deepEqual([hook({ tool_name: "mcp__render__create_service", tool_input: {} }), hook({ tool_name: "mcp__render__list_services", tool_input: {} }), hook({ tool_name: "Bash", tool_input: { command: "./gradlew :app:uploadCrashlyticsSymbols" } }),
    hook({ tool_name: "Bash", tool_input: { command: "hostctl deploy" } }), hook({ tool_name: "Bash", tool_input: { command: "hostctl deploy --dry-run" } })], [2, 0, 2, 2, 0]);
});

test("set --local writes a machine fact into gloop.local.json: declared keys only, in their shape, values never printed", () => {
  const { root, piecesDir } = initialised();
  const base = { files: [{ from: "files/x.txt", to: "x.txt", kind: "seed" }] };
  addPiece(piecesDir, "boxes", { ...base, local: { keys: [{ key: "dockerContext", shape: "string", why: "w" }, { key: "dockerHost", shape: "host", why: "w" }, { key: "allowEndpoints", shape: "list", why: "w" }, { key: "keyFile", shape: "path", optional: true, why: "w" }], allocate: { boxPort: { type: "port" } } } }, { "files/x.txt": "x\n" });
  addPiece(piecesDir, "later", { ...base, local: { keys: [{ key: "laterContext", shape: "string", why: "w" }] } }, { "files/x.txt": "x\n" });
  assert.equal(ship(root, ["add", "boxes"], piecesDir).code, 0);
  const config = readFileSync(join(root, "gloop.config.json"), "utf8");
  let r = ship(root, ["set", "--local", "dockerContext=build-box", "allowEndpoints=ssh://build-box, unix:///var/run/docker.sock", "boxPort=24555", "keyFile=~/.acme/key.json"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.ok(!/build-box|24555|key\.json/.test(r.all), "a value was printed");
  assert.match(r.out, /dockerContext: set\nallowEndpoints: set\nboxPort: set\nkeyFile: set/);
  const local = json(root, "gloop.local.json");
  assert.deepEqual([local.dockerContext, local.allowEndpoints, local.boxPort, local.keyFile], ["build-box", ["ssh://build-box", "unix:///var/run/docker.sock"], 24555, "~/.acme/key.json"]);
  assert.equal(readFileSync(join(root, "gloop.config.json"), "utf8"), config, "the tracked config is not touched");
  assert.match(ship(root, ["set", "--local", "dockerContext=other-box"], piecesDir).out, /dockerContext: changed/);
  // A key of a piece that is not installed yet is kept for later (the day-0 Docker answer).
  r = ship(root, ["set", "--local", "laterContext=build-box"], piecesDir);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /a key of the piece later, which is not installed yet/);
  // Refused: the key the guard reads as policy, an undeclared key, a wrong shape, a hostile value.
  r = ship(root, ["set", "--local", "dockerHost=203.0.113.9"], piecesDir);
  assert.equal(r.code, 1);
  assert.match(r.err, /the guard reads this key as policy.*the owner edits gloop\.local\.json by hand/);
  for (const key of ["iosDevice", "iosDeviceReplaceApp", "androidDevice", "androidDeviceReplaceApp"]) {
    r = ship(root, ["set", "--local", `${key}=auto`], piecesDir);
    assert.equal(r.code, 1, key);
    assert.match(r.err, /this key is the owner's decision \(it lets tests install a build on a real device\).*the owner edits gloop\.local\.json by hand/, key);
  }
  assert.match(ship(root, ["set", "--local", "apiToken=abc"], piecesDir).err, /no piece declares this key\. Keys of the installed pieces: .*dockerContext/);
  for (const bad of ["boxPort=80", "boxPort=abc", "keyFile=relative/key.json", "allowEndpoints=", "dockerContext=a\nb", "__proto__=x", "--local"]) assert.notEqual(ship(root, ["set", "--local", bad], piecesDir).code, 0, bad);
  assert.equal(ship(root, ["set", "--local"], piecesDir).code, 2);
  const after = json(root, "gloop.local.json");
  assert.deepEqual([after.dockerContext, after.boxPort, after.dockerHost ?? null, Object.hasOwn(after, "apiToken")], ["other-box", 24555, null, false]);
});

test("init prints what comes next in the order of the skill's steps: commit, pieces, doctor --allocate, owner steps, check", () => {
  const root = temp();
  const r = ship(root, ["init", "--name", "Acme Notes", "--slug", "acme", "--surfaces", "ios,web"], pieces());
  assert.equal(r.code, 0, r.all);
  const next = r.out.slice(r.out.indexOf("Next, in this order:"));
  const order = ["docs/decisions.md (with the Edit tool)", 'git add -A && git commit -m "chore: scaffold Acme Notes"', "node <skill>/scripts/gloop.mjs add features · add ios · add web", "node tools/gloop/doctor.mjs --allocate",
    "node tools/gloop/setup.mjs pending", "node tools/gloop/check.mjs --all", "node tools/gloop/conf.mjs get --local gloopSkill"].map((x) => next.indexOf(x));
  assert.ok(order.every((i) => i >= 0), next);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), `out of order:\n${next}`);
  assert.deepEqual(next.split("\n").filter((l) => /^ {2}\d\. /.test(l)).map((l) => l.trim()[0]), ["1", "2", "3", "4", "5", "6"]);
  // The hub skill names the same commands in the same order (steps 3 to 6, then the checks).
  const whole = readFileSync(join(dirname(INSTALLER), "..", "SKILL.md"), "utf8");
  const hub = whole.slice(whole.indexOf("\n## Steps"));
  const inHub = ['git add -A && git commit -m "chore: scaffold', "scripts/gloop.mjs add features", "node tools/gloop/doctor.mjs --allocate", "node tools/gloop/setup.mjs pending", "node tools/gloop/check.mjs --all"].map((x) => hub.indexOf(x));
  assert.ok(inHub.every((i) => i >= 0), `the hub skill no longer names one of the commands: ${inHub}`);
  assert.deepEqual(inHub, [...inHub].sort((a, b) => a - b), "the hub skill's order changed: change init's list with it");
  // Without surfaces the line says which pieces a surface is.
  const bare = temp();
  assert.match(ship(bare, ["init", "--name", "Bare", "--slug", "bare"], pieces()).out, /3\. Install the day-0 pieces: {2}node <skill>\/scripts\/gloop\.mjs add features \(then `add` each surface the product has: ios, android, web, backend\)/);
});

test("a piece can name connector tools that are blocked by name: validated, and merged into the guard's list per server word", () => {
  const { root, piecesDir } = initialised();
  assert.ok(json(root, "tools/gloop/guarded.json").connectorTools.github.includes("merge_*"), "core ships the code-host list");
  const base = { files: [{ from: "files/x.txt", to: "x.txt", kind: "seed" }] };
  for (const [what, connectorTools] of [["a list in place of an object", ["merge_*"]], ["an empty list", { gitlab: [] }], ["a pattern with other characters", { gitlab: ["Merge Request"] }], ["only a star", { gitlab: ["**"] }], ["a word that is not a word", { "Git Lab": ["merge_*"] }]]) {
    addPiece(piecesDir, "forge", { ...base, guard: { connectorTools } }, { "files/x.txt": "x\n" });
    assert.notEqual(ship(root, ["validate", "forge"], piecesDir).code, 0, `accepted: ${what}`);
  }
  for (const [what, connectorReads] of [["a word in place of a list", "query_logs"], ["an empty list", []], ["only a star", ["*"]], ["a pattern with other characters", ["Query Logs"]]]) {
    addPiece(piecesDir, "forge", { ...base, guard: { connectorReads } }, { "files/x.txt": "x\n" });
    assert.notEqual(ship(root, ["validate", "forge"], piecesDir).code, 0, `accepted: ${what}`);
  }
  assert.ok(json(root, "tools/gloop/guarded.json").connectorTools.github.includes("run_workflow"), "core blocks the tools that start a workflow run");
  assert.ok(json(root, "tools/gloop/guarded.json").connectorReads.includes("query_logs"), "core ships the names that read");
  addPiece(piecesDir, "forge", { ...base, guard: { connectorTools: { gitlab: ["accept_merge_request", "*protected_branch*"], github: ["cancel_workflow_run"] }, connectorReads: ["explain_*"] } }, { "files/x.txt": "x\n" });
  assert.equal(ship(root, ["add", "forge"], piecesDir).code, 0);
  const tools = json(root, "tools/gloop/guarded.json").connectorTools;
  assert.deepEqual(tools.gitlab, ["accept_merge_request", "*protected_branch*"]);
  assert.ok(tools.github.includes("merge_*") && tools.github.includes("cancel_workflow_run"), "added to the list that was there");
  const reads = json(root, "tools/gloop/guarded.json").connectorReads;
  assert.ok(reads.includes("query_logs") && reads.includes("explain_*"), "a piece's read names are added to the list");
  const hook = (name) => spawnSync("node", [join(root, "tools/gloop/guard.mjs")], { cwd: root, encoding: "utf8", env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", cwd: root, tool_name: name, tool_input: {} }) }).status;
  assert.deepEqual(["mcp__gitlab__accept_merge_request", "mcp__gitlab__unprotect_protected_branch", "mcp__gitlab__create_merge_request", "mcp__github__cancel_workflow_run", "mcp__github__merge_pull_request", "mcp__github__create_issue",
    "mcp__github__run_workflow", "mcp__github__actions_run_trigger", "mcp__claude_ai_Supabase__explain_plan", "mcp__claude_ai_Supabase__query_logs", "mcp__claude_ai_Supabase__generate_typescript_types", "mcp__claude_ai_Supabase__execute_sql"].map(hook), [2, 2, 0, 2, 2, 0, 2, 2, 0, 0, 0, 2]);
});
