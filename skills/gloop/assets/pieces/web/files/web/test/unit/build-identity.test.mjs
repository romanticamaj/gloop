// gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
// Protects: the deploy fingerprint (version.json in every build mode), the pinned region, the ignored-build rule and the preview rule.
// Scope: reads this website's config files and runs the pure rule functions in web/scripts; no build, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIdentity } from "../../scripts/write-version.mjs";
import { previewProblem, shouldBuild, validRules } from "../../scripts/deploy-rules.mjs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const json = (f) => JSON.parse(readFileSync(join(WEB, f), "utf8"));
const rules = json("deploy.config.json");

test("every build mode writes version.json first", () => {
  const { scripts } = json("package.json");
  for (const name of ["build", "dev"]) assert.match(scripts[name], /^node scripts\/write-version\.mjs && next /, `scripts.${name}`);
});

test("version.json is a build product, never committed", () => {
  assert.equal(spawnSync("git", ["check-ignore", "-q", "public/version.json"], { cwd: WEB }).status, 0, "add web/public/version.json to .gitignore");
});

test("build identity has a commit, a time, a tree and its source; the host's commit variable wins", () => {
  const v = buildIdentity(WEB, { ...process.env, VERCEL_GIT_COMMIT_SHA: "" });
  assert.match(v.commit, /^([0-9a-f]{40}|unknown)$/);
  assert.ok(["git", "env", "unknown"].includes(v.source), `source is ${v.source}`);
  if (v.source === "env") assert.deepEqual([v.tree, v.dirty], [null, null], "without a checkout nothing is claimed about the files");
  else assert.match(v.tree, /^([0-9a-f]{40}|unknown)$/);
  assert.ok(!Number.isNaN(Date.parse(v.built_at)));
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(buildIdentity(WEB, { ...process.env, VERCEL_GIT_COMMIT_SHA: sha }).commit, sha);
});

test("hosting config: region pinned, ignored-build rule wired, deploy rules valid", () => {
  const vercel = json("vercel.json");
  assert.ok(Array.isArray(vercel.regions) && vercel.regions.length === 1 && /^[a-z]{3}\d$/.test(vercel.regions[0]), "vercel.json regions: exactly one region id, next to the database");
  assert.equal(vercel.ignoreCommand, "node scripts/ignore-build.mjs");
  assert.deepEqual(validRules(rules), []);
});

test("ignored-build rule: only site paths trigger a build; unknown builds; previews off never build", () => {
  const r = { sitePaths: ["web/"], previews: "off" };
  assert.equal(shouldBuild({ VERCEL_ENV: "production" }, r, 0).build, false);
  assert.equal(shouldBuild({ VERCEL_ENV: "production" }, r, 1).build, true);
  assert.equal(shouldBuild({ VERCEL_ENV: "production" }, r, 128).build, true);
  assert.equal(shouldBuild({ VERCEL_ENV: "preview" }, r, 1).build, false);
  assert.equal(shouldBuild({ VERCEL_ENV: "preview" }, { ...r, previews: "test-backend" }, 1).build, true);
});

test("a preview build never proceeds against the production backend", () => {
  assert.equal(previewProblem({ VERCEL_ENV: "production" }, { previews: "off" }), null);
  assert.match(previewProblem({ VERCEL_ENV: "preview" }, { previews: "off" }), /Preview deployments are off/);
  assert.match(previewProblem({ VERCEL_ENV: "preview" }, { previews: "test-backend" }), /not marked as using the test backend/);
  assert.equal(previewProblem({ VERCEL_ENV: "preview", BACKEND_ENV: "test" }, { previews: "test-backend" }), null);
});
