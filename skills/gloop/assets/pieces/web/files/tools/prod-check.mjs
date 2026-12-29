// gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
// Is production what the repo says? Read-only. Fails closed: anything it cannot verify is a failure.
//
//   node tools/gloop/prod-check.mjs [<url>] [--branch <name>] [--remote <name>] [--expect <sha>] [--wait <seconds>] [--require-tree]
//
// 1. The live <url>/version.json commit must equal the head of the production branch on the remote
//    (branches.production in gloop.config.json; --expect <sha> names the commit directly).
//    One exception: the head differs from the live commit only in paths that cannot change the site
//    (web/deploy.config.json "sitePaths"), because the host skips those builds.
//    The fingerprint says where its identity comes from ("source"), and that decides how much is verified:
//      "git"  the build ran in a git checkout. It must say the build was clean: "dirty" is exactly false and
//             "tree" is a 40-character hash; when the live commit is in this checkout, "tree" must be that
//             commit's tree. Result line: "ok". When the live commit is not in this checkout the tree cannot
//             be compared: that is the weaker result below (git fetch, then run again).
//      "env"  the build had no checkout and took the commit from the build environment ("tree" and "dirty"
//             are null). Only the commit can be compared.
//    The weaker result has its own line, "OK (commit only): …", and the last line says "verified (commit only".
//    --require-tree turns the weaker result into a failure.
//    Anything else fails: no "source", "dirty": true, "commit": "unknown", or fields that do not fit the source.
// What the live site sends is data from outside: a value is printed only cut to 60 characters with everything
// but plain printable characters replaced, and "built_at" only when it is an ISO-8601 timestamp (else "unknown").
// 2. Read-only smoke from gloop.config.json "web.smoke": [{path, status, contains, header: {name, contains}}].
//    GET only. "/" must answer 200 even when the list is empty.
// Every request stays on the site's own origin: a path that names another host ("//host/x", "/\host/x") is
// refused before anything is sent, and a redirect to another origin is not followed (it is a failure).
// Without <url> the address is "web.url" in gloop.config.json (set when the owner step web-domain is done).
// --expect takes a commit id of 7 to 40 hex characters; a short one must name a commit in this repository.
// --configured takes the address and the remote from the project only (web.url, origin, the production branch):
// with it a URL, --remote and --branch are refused. It is the only form an owner step's verify may use
// (readOnly in piece.json), so a verify command cannot make this script fetch an address or contact a remote
// that its caller chose.
// --wait polls step 1 until it passes or the time is up (a deploy takes a while to go live).
// Exit: 0 verified · 1 not verified · 2 usage.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "usage: node tools/gloop/prod-check.mjs [<url>] [--branch <name>] [--remote <name>] [--expect <sha>] [--wait <seconds>] [--require-tree]\n       node tools/gloop/prod-check.mjs --configured [--expect <sha>] [--wait <seconds>] [--require-tree]";
const usage = (msg) => { console.error(`prod-check: ${msg}\n${USAGE}`); process.exit(2); };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const opt = { url: null, branch: null, remote: null, expect: null, wait: 0, configured: false, requireTree: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (["--branch", "--remote", "--expect", "--wait"].includes(a)) {
    const v = argv[i += 1];
    if (v === undefined || v.startsWith("--")) usage(`${a} needs a value`);
    opt[a.slice(2)] = v;
  } else if (a === "--configured") opt.configured = true;
  else if (a === "--require-tree") opt.requireTree = true;
  else if (a.startsWith("-")) usage(`unknown flag ${a}`);
  else if (opt.url) usage(`unexpected argument ${a}`);
  else opt.url = a;
}
if (opt.configured && (opt.url || opt.remote || opt.branch)) usage("--configured reads the address, the remote and the branch from gloop.config.json: it takes no <url>, --remote or --branch");
// A remote is named, never given as a URL or a path: `git ls-remote <url>` would contact any address, and a
// value starting with "-" would be read by git as an option.
if (opt.remote !== null && !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(opt.remote)) usage("--remote takes the name of a configured remote (letters, digits, . _ -), not a URL or a path");
if (opt.branch !== null && !/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(opt.branch)) usage("--branch takes a plain branch name");
opt.remote = opt.remote || "origin";
opt.wait = Number(opt.wait);
if (!Number.isFinite(opt.wait) || opt.wait < 0) usage("--wait takes a number of seconds");
if (opt.expect && !/^[0-9a-f]{7,40}$/.test(opt.expect)) usage("--expect takes a commit id of 7 to 40 hex characters");

const readJson = (rel, fallback) => { try { return JSON.parse(readFileSync(join(ROOT, rel), "utf8")); } catch { return fallback; } };
const config = readJson("gloop.config.json", {});
const branch = opt.branch || config.branches?.production || "main";
if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(branch)) usage("branches.production in gloop.config.json is not a plain branch name");
// The same hardening core's verify commands get, plus: no transport that runs a program named in a remote URL.
const GIT_SAFE = ["-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit", "-c", "protocol.ext.allow=never"];
const git = (args) => spawnSync("git", [...GIT_SAFE, ...args], { cwd: ROOT, encoding: "utf8" });
if (!opt.url) opt.url = typeof config.web?.url === "string" ? config.web.url : "";
if (!opt.url) usage('no site address: pass <url>, or record it once with `gloop.mjs set web.url=https://<domain>` (owner step web-domain)');
let base;
try { base = new URL(opt.url); } catch { usage(`not a URL: ${opt.url}`); }
if (!["http:", "https:"].includes(base.protocol)) usage(`not an http(s) URL: ${opt.url}`);
if (opt.expect && opt.expect.length < 40) {
  const full = git(["rev-parse", "--verify", "--quiet", `${opt.expect}^{commit}`]);
  if (full.status !== 0) { console.error(`prod-check: --expect ${opt.expect} names no commit in this repository`); process.exit(1); }
  opt.expect = full.stdout.trim();
}

let fails = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
// The weaker pass: the commit matched, the files it was built from could not be checked. Its own line, so a
// reader or a script can tell it from "ok" (grep "commit only").
const COMMIT_ONLY = "OK (commit only)";
const NO_CHECKOUT = "the build had no git checkout, so the tree was not verified";
let commitOnly = false;

// Values from the live site (version.json fields, response headers, a redirect target) reach the terminal and
// the logs only through these two: no control or non-ASCII characters, at most 60 characters.
function clip(text) {
  const plain = String(text).replace(/[^\x20-\x7e]/g, "?");
  return plain.length > 60 ? `${plain.slice(0, 60)}… (${plain.length} characters)` : plain;
}
function show(value) {
  let text;
  try { text = JSON.stringify(value); } catch { text = undefined; }
  return clip(text === undefined ? String(value) : text);
}
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const builtAt = (value) => (typeof value === "string" && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value)) ? value : "unknown");
const bad = (msg) => { fails += 1; console.log(`  FAIL  ${msg}`); };

// A path on this site. To a URL parser "//host/x" and "/\host/x" are addresses on another host, so the text is
// checked first and the built URL's origin second (the parser also drops tabs and line breaks inside a path).
const PATH_RULE = "path must start with one / and name a path on this site";
function siteUrl(path) {
  if (typeof path !== "string" || !path.startsWith("/") || /^\/[/\\]/.test(path)) throw new Error(PATH_RULE);
  const url = new URL(path, base);
  if (url.origin !== base.origin) throw new Error(`${JSON.stringify(path)} is on another origin (${url.origin}); ${PATH_RULE}`);
  return url;
}

const MAX_REDIRECTS = 5;
async function get(path) {
  let url = siteUrl(path);
  url.searchParams.set("_", String(Date.now()));   // never a cached copy
  for (let hop = 0; ; hop += 1) {
    // Redirects are followed by hand, so that none leaves the site: the next address is checked before it is fetched.
    const res = await fetch(url, { method: "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(20000), headers: { "cache-control": "no-cache" } });
    const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!to) return { status: res.status, headers: res.headers, text: await res.text() };
    await res.body?.cancel();
    if (hop === MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects`);
    let next;
    try { next = new URL(to, url); } catch { throw new Error(`redirects to ${show(to)}, which is not a URL`); }
    if (next.origin !== base.origin) throw new Error(`redirects to another origin (${clip(next.origin)}); not followed`);
    url = next;
  }
}

function expectedCommit() {
  if (opt.expect) return { sha: opt.expect, from: "--expect" };
  const r = git(["ls-remote", opt.remote, `refs/heads/${branch}`]);
  const sha = (r.stdout || "").split(/\s/)[0];
  if (r.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return { sha: null, from: `git ls-remote ${opt.remote} refs/heads/${branch}`, error: (r.stderr || "no such branch").trim().split("\n")[0] };
  return { sha, from: `${opt.remote}/${branch}` };
}

// True when nothing under the site paths differs between the live commit and the branch head.
function onlyNonSiteChanges(live, head) {
  const rules = readJson("web/deploy.config.json", null);
  if (!rules || !Array.isArray(rules.sitePaths) || !rules.sitePaths.length) return { same: false, why: "web/deploy.config.json has no sitePaths" };
  for (const sha of [live, head]) if (git(["cat-file", "-e", `${sha}^{commit}`]).status !== 0) return { same: false, why: `commit ${sha.slice(0, 12)} is not in this checkout (git fetch, then run again)` };
  if (git(["merge-base", "--is-ancestor", live, head]).status !== 0) return { same: false, why: "the live commit is not an ancestor of the branch head" };
  const d = git(["diff", "--quiet", live, head, "--", ...rules.sitePaths]);
  return d.status === 0 ? { same: true } : { same: false, why: `site paths changed between ${live.slice(0, 12)} and ${head.slice(0, 12)}` };
}

async function versionCheck() {
  const want = expectedCommit();
  if (!want.sha) return `cannot read the expected commit (${want.from}: ${want.error}); not verified`;
  let live;
  try {
    const res = await get("/version.json");
    if (res.status !== 200) return `/version.json answered ${res.status}; the deploy is not live or the build wrote no fingerprint`;
    live = JSON.parse(res.text);
  } catch (e) { return `/version.json could not be read (${e.name === "SyntaxError" ? "not JSON" : e.message}); not verified`; }
  if (live === null || typeof live !== "object" || Array.isArray(live)) return "/version.json is not a JSON object; not verified";
  if (typeof live.commit !== "string" || !/^[0-9a-f]{40}$/.test(live.commit)) return `/version.json has no usable commit (got ${show(live.commit)}); not verified`;
  if (live.dirty === true) return `the live build was made from uncommitted files (dirty); it is not commit ${live.commit.slice(0, 12)}`;
  if (live.source === "env") return envVerdict(live, want);
  if (live.source !== "git") return `/version.json does not say where its identity comes from (source is ${show(live.source)}, want "git" or "env"; a build made before write-version.mjs wrote it must be deployed again); not verified`;
  // Only a positive answer counts: a missing or null field means the build could not tell, which is not "clean".
  if (live.dirty !== false) return `/version.json does not say the build was clean (dirty is ${show(live.dirty)}, want false); not verified`;
  if (typeof live.tree !== "string" || !/^[0-9a-f]{40}$/.test(live.tree)) return `/version.json has no usable tree (got ${show(live.tree)}); not verified`;
  const local = git(["rev-parse", "--verify", "--quiet", `${live.commit}^{tree}`]);
  const localTree = local.status === 0 ? local.stdout.trim() : null;
  if (localTree && localTree !== live.tree) return `live tree ${live.tree.slice(0, 12)} is not the tree of commit ${live.commit.slice(0, 12)} (${localTree.slice(0, 12)}): the build was not made from that commit's files`;
  // The build says it was clean, but without the commit here nothing confirms that its tree is the commit's.
  const notCompared = `tree not compared: commit ${live.commit.slice(0, 12)} is not in this checkout (git fetch, then run again)`;
  if (!localTree && opt.requireTree) return `${notCompared}, and --require-tree asks for the tree`;
  const weak = localTree ? {} : { commitOnly: notCompared };
  const tree = localTree ? `; tree ${live.tree.slice(0, 12)} is that commit's tree` : "";
  if (live.commit === want.sha) return { ...weak, text: `live commit ${live.commit.slice(0, 12)} equals ${want.from} (built ${builtAt(live.built_at)})${tree}` };
  const skip = onlyNonSiteChanges(live.commit, want.sha);
  if (skip.same) return { ...weak, text: `live commit ${live.commit.slice(0, 12)} is behind ${want.from} ${want.sha.slice(0, 12)} only in paths that cannot change the site${tree}` };
  return `live commit ${live.commit.slice(0, 12)} is not ${want.from} ${want.sha.slice(0, 12)} (${skip.why})`;
}

// source "env": the build had no git checkout, so there is no tree to check. The commit must be the expected
// one (or behind it only in paths the host does not build for); the result is marked as the weaker one.
function envVerdict(live, want) {
  if (live.tree !== null || live.dirty !== null) return `/version.json says source "env" but also carries tree ${show(live.tree)} and dirty ${show(live.dirty)} (both must be null); not verified`;
  if (opt.requireTree) return `the live build had no git checkout (source "env"), so its tree cannot be verified, and --require-tree asks for that; commit ${live.commit.slice(0, 12)} is the build environment's word only`;
  if (live.commit === want.sha) return { commitOnly: NO_CHECKOUT, text: `live commit ${live.commit.slice(0, 12)} equals ${want.from} (built ${builtAt(live.built_at)})` };
  const skip = onlyNonSiteChanges(live.commit, want.sha);
  if (skip.same) return { commitOnly: NO_CHECKOUT, text: `live commit ${live.commit.slice(0, 12)} is behind ${want.from} ${want.sha.slice(0, 12)} only in paths that cannot change the site` };
  return `live commit ${live.commit.slice(0, 12)} is not ${want.from} ${want.sha.slice(0, 12)} (${skip.why})`;
}

console.log(`prod-check ${base.origin}`);
const deadline = Date.now() + opt.wait * 1000;
let verdict = await versionCheck();
while (typeof verdict === "string" && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, Math.min(10000, Math.max(1000, deadline - Date.now()))));
  verdict = await versionCheck();
}
if (typeof verdict === "string") bad(verdict);
else if (verdict.commitOnly) { commitOnly = true; console.log(`  ${COMMIT_ONLY}: ${verdict.commitOnly}\n        ${verdict.text}`); }
else ok(verdict.text);

const smoke = Array.isArray(config.web?.smoke) ? [...config.web.smoke] : [];
if (!smoke.some((s) => s.path === "/")) smoke.unshift({ path: "/", status: 200 });
for (const s of smoke) {
  try { siteUrl(s?.path); } catch (e) { bad(`smoke entry ${JSON.stringify(s)}: ${e.message}`); continue; }
  const unknown = Object.keys(s).filter((k) => !["path", "status", "contains", "header"].includes(k));
  if (unknown.length) { bad(`smoke ${s.path}: unknown key ${unknown.join(", ")} (GET only: path, status, contains, header)`); continue; }
  try {
    const res = await get(s.path);
    const want = s.status ?? 200;
    const problems = [];
    if (res.status !== want) problems.push(`status ${res.status}, want ${want}`);
    if (s.contains && !res.text.includes(s.contains)) problems.push(`body lacks ${JSON.stringify(s.contains)}`);
    if (s.header) {
      const got = res.headers.get(s.header.name) || "";
      if (!got.includes(s.header.contains ?? "")) problems.push(`header ${s.header.name} is ${show(got)}, want it to contain ${JSON.stringify(s.header.contains)}`);
    }
    if (problems.length) bad(`GET ${s.path}: ${problems.join("; ")}`); else ok(`GET ${s.path} ${res.status}`);
  } catch (e) { bad(`GET ${s.path}: ${e.message}`); }
}

console.log(fails ? `prod-check: NOT verified (${fails} failure(s))` : commitOnly ? "prod-check: verified (commit only: the tree was not verified; --require-tree makes this a failure)" : "prod-check: verified");
process.exit(fails ? 1 : 0);
