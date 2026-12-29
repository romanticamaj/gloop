// Protects: the project's meta gate really goes red for each thing it claims to guard (a meta-test that cannot fail guards nothing).
// Scope: runs the installed tools/gloop/test/meta.test.mjs in temp projects, green first, then one breakage per case.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitAll, project, put, putJson, readJson, sh } from "./helpers.mjs";

const meta = (root) => sh(root, "node --test tools/gloop/test/*.test.mjs");
function broken(name, breakIt, expected) {
  test(`red when ${name}`, () => {
    const root = project();
    breakIt(root);
    const r = meta(root);
    assert.equal(r.code, 1, `expected the meta gate to fail when ${name}`);
    assert.match(r.out, expected);
  });
}

test("green in a freshly initialised project", () => {
  const r = meta(project());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /# fail 0/);
});

test("skills an installer put into the project are not the project's files: the meta gate stays green and they select no gate", () => {
  const root = project();
  commitAll(root, "chore: start");
  // What `npx skills add` leaves behind, with content the project's own rules would refuse.
  put(root, ".agents/skills/other/scripts/serve.mjs", "fetch(\"http://localhost:4000/x\");\n");
  put(root, ".agents/skills/other/test/thing.test.mjs", "import { test } from \"node:test\";\n");
  put(root, ".claude/skills/other/run.sh", "#!/usr/bin/env bash\nname=x\necho \"$name\"\n");
  put(root, "skills-lock.json", "{}\n");
  const r = meta(root);
  assert.equal(r.code, 0, r.out);
  assert.equal(sh(root, "node tools/gloop/commit-check.mjs").code, 0);
  const plan = sh(root, "node tools/gloop/check.mjs --changed --plan");
  assert.equal(plan.code, 0, plan.all);
  assert.doesNotMatch(plan.all, /no path rule matches/);
  assert.match(plan.all, /\.claude\/skills\/other\/run\.sh matches \.claude\/\*\*/, "a rule in gates.json still applies to an installed skill");
  // The same files anywhere else are the project's own, and no rule covers them.
  put(root, "vendor/other/scripts/serve.mjs", "export const x = 1;\n");
  assert.match(sh(root, "node tools/gloop/check.mjs --changed --plan").all, /no path rule matches vendor\/other/);
});

broken("a path rule names a gate that does not exist", (root) => { const g = readJson(root, "gates.json"); g.paths.push({ match: "docs/**", gates: ["ghost"] }); putJson(root, "gates.json", g); }, /gate ghost is not defined/);
broken("a path rule matches no file", (root) => { const g = readJson(root, "gates.json"); g.paths.push({ match: "apps/ios/**", gates: [] }); putJson(root, "gates.json", g); }, /apps\/ios\/\*\*/);
broken("a gate command names a script that does not exist", (root) => { const g = readJson(root, "gates.json"); g.gates.unit = { cmd: "bash scripts/unit.sh", level: "fast" }; putJson(root, "gates.json", g); }, /unit: scripts\/unit\.sh/);
broken("a gate pipes its output", (root) => { const g = readJson(root, "gates.json"); g.gates.unit = { cmd: "npm test | tail -3", level: "fast" }; putJson(root, "gates.json", g); }, /hides the exit code/);
broken("a shell script uses a bare $var", (root) => put(root, "scripts/build.sh", "#!/usr/bin/env bash\nname=x\necho \"$name\"\n"), /scripts\/build\.sh:3/);
broken("a shell script has non-ASCII right after a variable", (root) => put(root, "scripts/say.sh", "#!/usr/bin/env bash\nlog=x\necho \"$log）\" # lint:allow-bare-var\n"), /non-ASCII right after a bare variable/);
broken("a shell script does not parse", (root) => put(root, "scripts/bad.sh", "#!/usr/bin/env bash\nif true; then\n"), /every \*\.sh parses/);
broken("a script hard-codes a port", (root) => put(root, "scripts/serve.mjs", "fetch(\"http://localhost:3000/health\");\n"), /hard-coded port/);
broken("a script hard-codes a home directory", (root) => put(root, "scripts/paths.sh", `#!/usr/bin/env bash\nKEYS="/${"Users"}/someone/.keys"\n`), /home directory path/);
broken("AGENTS.md is over its budget", (root) => appendFileSync(join(root, "AGENTS.md"), "\nfiller line\n".repeat(120)), /AGENTS\.md has \d+ lines; the budget is 170/);
broken("an AGENTS.md rule names nothing that enforces it", (root) => appendFileSync(join(root, "AGENTS.md"), "\n- Always be careful with the database.\n"), /add \[enforced: <script or test path>\] or \[unenforced YYYY-MM-DD\]/);
broken("an AGENTS.md rule names an enforcing file that does not exist", (root) => appendFileSync(join(root, "AGENTS.md"), "\n- Parity is kept. [enforced: tools/gloop/parity.mjs]\n"), /enforcing file tools\/gloop\/parity\.mjs does not exist/);
broken("gloop.local.json is no longer ignored", (root) => writeFileSync(join(root, ".gitignore"), readFileSync(join(root, ".gitignore"), "utf8").replace("gloop.local.json\n", "")), /gloop\.local\.json is ignored by git/);
broken("gloop.config.json holds an IP address", (root) => { const c = readJson(root, "gloop.config.json"); c.dockerHost = [10, 1, 2, 3].join("."); putJson(root, "gloop.config.json", c); }, /an IP address belongs in gloop\.local\.json/);
broken("an engine file was edited", (root) => appendFileSync(join(root, "tools/gloop/check.mjs"), "\n// local tweak\n"), /tools\/gloop\/check\.mjs \(core\): edited locally/);
broken("an engine file was deleted", (root) => sh(root, "rm tools/gloop/sweep-stale.sh"), /tools\/gloop\/sweep-stale\.sh \(core\): missing/);
broken("the guard hook was removed from settings.json", (root) => { const s = readJson(root, ".claude/settings.json"); delete s.hooks; putJson(root, ".claude/settings.json", s); }, /PreToolUse hook for Bash must run/);
broken("a guarded command was dropped from the list", (root) => { const g = readJson(root, "tools/gloop/guarded.json"); g.patterns = g.patterns.filter((p) => p !== "Bash(fastlane *)"); putJson(root, "tools/gloop/guarded.json", g); }, /guarded\.json lost Bash\(fastlane \*\)/);
broken("a test file lacks its header lines", (root) => put(root, "src/a.test.mjs", "import 'node:test';\n"), /a test file starts with two comment lines/);

test("allowed exceptions stay green: marked lines, quoted awk programs, an unenforced rule with a date", () => {
  const root = project();
  put(root, "scripts/ok.sh", "#!/usr/bin/env bash\nname=x\necho \"${name}\" | awk '{print $1}'\necho \"$name\" # lint:allow-bare-var\n");
  put(root, "scripts/ok.mjs", "const example = \"http://localhost:3000\"; // lint:allow-literal documentation example\n");
  appendFileSync(join(root, "AGENTS.md"), "\n- Screens are reviewed on a tablet too. [unenforced 2026-01-15]\n");
  const r = meta(root);
  assert.equal(r.code, 0, r.out);
});
