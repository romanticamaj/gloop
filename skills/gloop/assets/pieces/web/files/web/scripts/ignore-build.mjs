// gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
// The hosting provider's "ignored build step" (vercel.json "ignoreCommand"). Runs in web/ on the build machine.
// Exit 0 = skip this build, exit 1 = build. Rules and the list of paths: deploy.config.json and deploy-rules.mjs.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shouldBuild, validRules } from "./deploy-rules.mjs";

if (process.argv.length > 2) { console.error(`ignore-build: unknown argument: ${process.argv[2]}`); process.exit(1); }
const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let rules;
try { rules = JSON.parse(readFileSync(resolve(web, "deploy.config.json"), "utf8")); } catch { rules = null; }
if (!rules || validRules(rules).length) { console.log("ignore-build: deploy.config.json is missing or invalid; building"); process.exit(1); }

const git = (args) => spawnSync("git", args, { cwd: web, encoding: "utf8" });
const top = git(["rev-parse", "--show-toplevel"]);
let status = 2;
if (top.status === 0) {
  const previous = process.env.VERCEL_GIT_PREVIOUS_SHA || "HEAD^";
  status = spawnSync("git", ["diff", "--quiet", previous, "HEAD", "--", ...rules.sitePaths], { cwd: top.stdout.trim() }).status ?? 2;
}
const { build, reason } = shouldBuild(process.env, rules, status);
console.log(`ignore-build: ${build ? "build" : "skip"} (${reason})`);
process.exit(build ? 1 : 0);
