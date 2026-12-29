// Protects: the repository installs the same way in every coding agent it claims, and carries nothing private.
// Scope: reads the files of this repository only; nothing is installed and no agent is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (rel) => JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
const text = (rel) => readFileSync(join(ROOT, rel), "utf8");
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out); else out.push(relative(ROOT, full));
  }
  return out;
}
const files = walk(ROOT);
const SKILLS = ["gloop", "gloop-feature", "gloop-ship"];

test("every manifest names the same plugin and the same version", () => {
  const claude = json(".claude-plugin/plugin.json");
  const market = json(".claude-plugin/marketplace.json");
  const codex = json(".codex-plugin/plugin.json");
  const codexMarket = json(".agents/plugins/marketplace.json");
  const gemini = json("gemini-extension.json");
  for (const [where, m] of [["Claude plugin", claude], ["Claude marketplace entry", market.plugins[0]], ["Codex plugin", codex], ["Gemini extension", gemini]]) {
    assert.equal(m.name, "gloop", `${where}: name`);
    assert.equal(m.version, claude.version, `${where}: version`);
  }
  assert.match(claude.version, /^\d+\.\d+\.\d+$/);
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].source, "./", "the plugin is the repository root");
  assert.deepEqual(codexMarket.plugins.map((p) => [p.name, p.source.source, p.source.path]), [["gloop", "local", "./"]]);
  assert.equal(codex.skills, "./skills/");
  assert.deepEqual(codex.hooks, {}, "Codex must not look for a hooks file in the plugin: the guard is installed into the project, not into the agent");
  assert.ok(!existsSync(join(ROOT, "hooks")), "a hooks/ folder at the root would be loaded by Claude Code, Codex and Gemini CLI alike, each with its own format");
  for (const key of Object.keys(gemini)) assert.ok(["name", "version", "description", "contextFileName"].includes(key), `gemini-extension.json: ${key} is not a key this repository uses`);
});

test("there are exactly three skills, each a folder directly under skills/", () => {
  assert.deepEqual(files.filter((f) => f.endsWith("SKILL.md")).sort(), SKILLS.map((s) => `skills/${s}/SKILL.md`).sort(), "a SKILL.md anywhere else is picked up as an extra skill by agents that search folders");
});

for (const skill of SKILLS) {
  test(`skills/${skill}/SKILL.md follows the Agent Skills format`, () => {
    const body = text(`skills/${skill}/SKILL.md`);
    const front = /^---\n([\s\S]*?)\n---\n/.exec(body);
    assert.ok(front, "front matter");
    const name = /^name: (.+)$/m.exec(front[1]);
    const description = /^description: (.+)$/m.exec(front[1]);
    assert.equal(name && name[1], skill, "name equals the folder name");
    assert.match(skill, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(skill.length <= 64);
    assert.ok(description && description[1].length <= 1024, `description is ${description ? description[1].length : 0} characters; the limit is 1024`);
    // The description is a plain YAML scalar on one line. Lenient readers take anything; a strict one (the skills
    // CLI) drops the whole skill when the text holds what YAML reads as syntax.
    assert.ok(!/: |:$/.test(description[1]), `${skill}: the description has a colon followed by a space, which strict YAML reads as a nested mapping`);
    assert.ok(!/ #/.test(description[1]), `${skill}: the description has " #", which YAML reads as the start of a comment`);
    assert.ok(!/^[\[\]{}>|*&!%@`'"#,?:-]/.test(description[1]), `${skill}: the description starts with a character YAML reads as syntax`);
    assert.ok(body.split("\n").length <= 201, `${body.split("\n").length - 1} lines; the limit is 200, detail goes in references/`);
    for (const ref of new Set(body.match(/references\/[a-z0-9-]+\.md/g) || [])) assert.ok(existsSync(join(ROOT, "skills", skill, ref)), `${ref} is named but missing`);
  });
}

test("no private material: home folders, private addresses, mail addresses", () => {
  const bad = [];
  for (const f of files) {
    const raw = readFileSync(join(ROOT, f));
    if (raw.includes(0) || f === "tests/repo.test.mjs") continue;
    raw.toString("utf8").split("\n").forEach((line, i) => {
      if (/lint:allow-private/.test(line)) return;
      const home = /\/(?:Users|home)\/(?!someone\b|you\b|me\b|runner\b|<)[a-z][a-z0-9._-]+\//.exec(line);
      const address = /\b(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/.exec(line);
      const mail = /[A-Za-z0-9._%+-]+@(?!example\.(?:com|org)|users\.noreply\.github\.com|anthropic\.com)[A-Za-z0-9-]+\.(?:com|net|org|io|dev|tw)\b/.exec(line);
      for (const hit of [home, address, mail]) if (hit) bad.push(`${f}:${i + 1}: ${hit[0]}`);
    });
  }
  assert.deepEqual(bad, [], "write a placeholder, or put lint:allow-private on a line that only looks private");
});

test("the README install lines match the manifests", () => {
  const readme = text("README.md");
  for (const line of ["/plugin marketplace add romanticamaj/gloop", "/plugin install gloop@gloop", "codex plugin marketplace add romanticamaj/gloop", "codex plugin add gloop@gloop", "gemini extensions install https://github.com/romanticamaj/gloop", "npx skills add romanticamaj/gloop"]) assert.ok(readme.includes(line), `README.md lost the line: ${line}`);
});
