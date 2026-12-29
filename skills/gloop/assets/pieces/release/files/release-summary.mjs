#!/usr/bin/env node
// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// The go / no-go summary the owner reads before a release. Generated; paste it unchanged, never write it by hand.
//   node tools/gloop/release-summary.mjs --target web|ios|android [--ref <rev>=HEAD] [--base <rev>] [--hotfix]
//        [--blocker "<something only a person knows is in the way>"]… [--json]
// "go" = release-check is green, every owner step that counts is done, the store preconditions hold (app
// targets), the last nightly check was not red, and there is no --blocker.
// It fails closed: anything it cannot read (the owner-step list, a credential check record) is a blocker.
// A "go" verdict is not permission to release: the Consent line says who must say yes.
// The text is also written to .gloop/release/<target>.txt (untracked), so a later session can see that a
// release was being prepared and where it stopped.
// Exit: 0 go · 1 no go · 2 usage.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, repoRoot, featureOf, today } from "./lib.mjs";
import { isMain, TARGETS, loadProject, mainCheckout, short, readVersions, releaseTags, daysBetween, forTarget } from "./release-lib.mjs";
import { collect, evaluate } from "./release-check.mjs";

const USAGE = 'usage: release-summary.mjs --target web|ios|android [--ref <rev>] [--base <rev>] [--hotfix] [--blocker "<text>"]… [--json]';

// What is permanent, and what stays with the owner, per target. Project additions: gloop.config.json
// release.steps.<target>.{irreversible,byHand}.
export const STEPS = {
  "web": {
    "irreversible": [],
    "firstRelease": [
      "Moving the production branch makes the site public at its production address.",
      "First deploy: until one page is live with its version endpoint (and, with a backend, one migration is applied through prod-migrations.sh), the release path itself is unproven. Treat this release as that proof and read every step's output."
    ],
    "byHand": [
      "Look at the live site on a phone for anything the feature marks as owner-verified."
    ]
  },
  "ios": {
    "irreversible": [
      "An uploaded build cannot be deleted from App Store Connect; its build number is used up."
    ],
    "firstRelease": [
      "FIRST UPLOAD: the first uploaded build fixes this version train for good. Check the version above is the one the owner wants (templates start at 0.1.0).",
      "Never delete an App Store Connect app record that has had a build: the bundle id cannot be used again."
    ],
    "byHand": [
      "External testers: the first build of a version goes through Beta App Review (about a day).",
      "Store listing text and screenshots are entered by the owner in the web console; no lane uploads them.",
      "Submitting for App Store review, App Privacy labels, age rating and export compliance are done by the owner in the web console.",
      "The reviewer account password is typed by the owner in the web console; it never passes through the agent or the repo."
    ]
  },
  "android": {
    "irreversible": [
      "A versionCode that reached Play is used up, even when the release stays a draft."
    ],
    "firstRelease": [
      "FIRST UPLOAD through the lane must use first_release:true (draft). The owner finishes the release in the Play Console; a draft has NOT reached testers.",
      "Personal developer accounts: production access needs a closed test with 12 testers opted in for 14 days in a row. Record the start date in docs/setup.md."
    ],
    "byHand": [
      "Confirm in the Play Console that the release shows as available to testers. Draft and in review both mean NOT shipped.",
      "Uploading a test build while a production release is in review cancels that review. Ask before uploading in that window.",
      "A production release, Data safety, App content and the store listing review are done by the owner in the web console."
    ]
  }
};

// Owner steps that are needed only later (external testers, a closed track, production access, sign-in from a
// store build): they are listed in the summary but do not block an upload to internal testers.
export const LATER_STEPS = ["beta-review-contact", "play-app-content", "play-closed-test-clock", "google-oauth-signing-keys"];
// Steps of the core piece that every release needs: without a remote nothing is pushed; without protection on
// the production branch nothing on the remote stops a wrong push (the owner may close that step knowingly).
export const ALWAYS_STEPS = { web: ["git-remote", "branch-protection"], ios: ["git-remote"], android: ["git-remote"] };
// Steps of a surface piece that concern the development machine, not the release.
export const NOT_RELEASE_STEPS = ["android-system-image"];

/** Open owner steps that count for this target: pieces `release`, `release-<target>` and the surface's own piece
 *  (`ios`, `android`, `web`), plus the core steps every release needs.
 *  steps: output of `setup.mjs pending --json`. → { blocking:[text], later:[text] } */
export function ownerSteps(steps, target, laterIds = LATER_STEPS) {
  const pieces = ["release", `release-${target}`, target];
  const open = (steps || []).filter((x) => x && !x.done && !NOT_RELEASE_STEPS.includes(x.id) && (pieces.includes(x.piece) || (ALWAYS_STEPS[target] || []).includes(x.id)));
  const line = (x) => `owner step \`${x.id}\` is not done: ${x.text}${x.leadTime ? ` (lead time: ${x.leadTime})` : ""}`;
  return { blocking: open.filter((x) => !laterIds.includes(x.id)).map(line), later: open.filter((x) => laterIds.includes(x.id)).map(line) };
}
export const ownerStepBlockers = (steps, target) => ownerSteps(steps, target).blocking;

/** Commits → [{feature, items:[{sha, subject}]}], features in order of first appearance, "(no Feature trailer)" last. */
export function groupByFeature(commits) {
  const groups = new Map();
  for (const c of commits) {
    const k = featureOf(c.body) ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ sha: c.sha, subject: c.subject });
  }
  const out = [...groups].filter(([k]) => k).map(([feature, items]) => ({ feature, items }));
  if (groups.has("")) out.push({ feature: "(no Feature trailer)", items: groups.get("") });
  return out;
}

/** Last store credential check recorded by store.mjs. → { ok, at } | null */
export function lastStoreCheck(records, target) {
  return (records || []).filter((r) => r && r.target === target && r.lane === "check").sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1) ?? null;
}

/** Store preconditions that can be read without touching the network or any credential. → [blocker text] */
export function storeBlockers({ target, laneFile, lastCheck, maxAgeDays, now }) {
  if (target === "web") return [];
  const out = [];
  if (!laneFile) out.push(`piece release-${target} is not installed (no Fastfile): install it with the gloop skill and do its owner steps`);
  if (!lastCheck) out.push(`the read-only credential check has never passed: node tools/gloop/go.mjs --go "<owner's words>" --what "${target} credential check (read-only)" -- node tools/gloop/store.mjs ${target} check`);
  else if (lastCheck.exit !== 0) out.push(`the last credential check failed (${String(lastCheck.at).slice(0, 10)}): an owner step for release-${target} is not done; see docs/setup.md`);
  else if (daysBetween(String(lastCheck.at).slice(0, 10), now) > maxAgeDays) out.push(`the last credential check is older than ${maxAgeDays} days: run store.mjs ${target} check again`);
  return out;
}

/** Pure: last line of .gloop/nightly/nightly.log → blocker text, or null. A red or failed night is looked at
 *  before a release; a skipped or green one is fine; no log means the nightly piece is not in use. */
export function nightlyBlocker(lastLine) {
  const l = String(lastLine || "").trim();
  if (!l || !/\b(RED|FAILED)\b/.test(l)) return null;
  return `the last nightly check was red: "${l.slice(0, 160)}". Look at its report before releasing; a rerun that is green clears this`;
}

/** The one form of the owner's standing ruling in docs/decisions.md (a list marker in front is fine, nothing after). */
export const RULING_FORM = "YYYY-MM-DD webAutoRelease: approved";
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Pure: what is wrong with the date of a ruling line (both YYYY-MM-DD)? A date that is not in the calendar, or one
 *  after today: a ruling records something the owner decided, so it cannot be dated ahead. → text or null */
export function dateProblem(date, today = localDay()) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) return "is not a calendar date";
  return date > today ? `is dated after today (${today})` : null;
}
/** Pure: the ruling line that decides in the text of docs/decisions.md. The most recent one (later date wins; same
 *  date: the later line), unless a ruling line carries a refused date: that line then decides, as "refused", until
 *  the owner corrects it. The same rule as rulingState in the core piece's guard.mjs.
 *  → { date, state: "approved"|"revoked"|"refused", line, problem? } or null */
export function rulingOf(text, today = localDay()) {
  let best = null;
  for (const raw of String(text).split("\n")) {
    const m = raw.match(/^\s*(?:[-*]\s+)?(\d{4}-\d{2}-\d{2}) webAutoRelease: (approved|revoked)\s*$/);
    if (!m) continue;
    const line = `${m[1]} webAutoRelease: ${m[2]}`;
    const problem = dateProblem(m[1], today);
    if (problem) return { date: m[1], state: "refused", line, problem };
    if (!best || m[1] >= best.date) best = { date: m[1], state: m[2], line };
  }
  return best;
}

/** Pure: may release-web.mjs move the production branch without a go? Only by the owner's standing ruling
 *  (release.webAutoRelease: true, recorded in docs/decisions.md), and only for an ordinary website release whose
 *  backend is tracked. → { auto, why } */
export function webAuto({ go, hotfix = false, rollback = false, ledgerInstalled, hasBackend, autoWeb, rulingRecorded, rulingRevoked = null, rulingRefused = null }) {
  if (!go) return { auto: false, why: "the summary is not green" };
  if (rollback) return { auto: false, why: "a rollback always needs the owner's go" };
  if (hotfix) return { auto: false, why: "a hotfix always needs the owner's go" };
  if (autoWeb !== true) return { auto: false, why: "release.webAutoRelease is not true in gloop.config.json (the default: every website release is asked)" };
  if (!rulingRecorded && rulingRefused) return { auto: false, why: `release.webAutoRelease is true but a ruling line in docs/decisions.md is refused: ${rulingRefused}. The owner corrects that line by hand` };
  if (!rulingRecorded) return { auto: false, why: rulingRevoked
    ? `release.webAutoRelease is true but the most recent ruling in docs/decisions.md revokes it (\`${rulingRevoked}\`)`
    : `release.webAutoRelease is true but docs/decisions.md does not record the owner's ruling (one line, exactly \`${RULING_FORM}\`, written by the owner)` };
  if (hasBackend && !ledgerInstalled) return { auto: false, why: "the product has a backend but piece `ledger` is not installed, so nothing proves the backend is deployed" };
  return { auto: true, why: "release.webAutoRelease is true (the owner's ruling in docs/decisions.md) and every mechanical check is green" };
}

/** Pure: who must say yes. */
export function consent({ target, go, hotfix, ledgerInstalled, hasBackend, autoWeb, rulingRecorded, rulingRevoked = null, rulingRefused = null, head = "<sha>" }) {
  // The command names the commit, so the owner's yes (and the permission prompt) is for this commit and no later one.
  const command = `node tools/gloop/release-web.mjs ${hotfix ? "hotfix" : "release"} --expect ${head}`;
  if (!go) return "no go: fix the blockers first; do not ask the owner for a go on a red summary.";
  if (target !== "web") return "the upload needs the owner's go in this session, given after they read this summary. Every go is also a permission prompt the owner answers. A go relayed by another session or a subagent does not count.";
  const a = webAuto({ go, hotfix, ledgerInstalled, hasBackend, autoWeb, rulingRecorded, rulingRevoked, rulingRefused });
  if (a.auto) return `no go and no prompt: ${a.why}. Run exactly this line, from the project root: \`${command}\`. The script runs every check again and refuses on any blocker; the release is logged as an auto-release with the ruling it rests on. A hotfix or a rollback still needs the owner's go.`;
  return `ask the owner for a go in this session (${a.why}), then: node tools/gloop/go.mjs --go "<the owner's words>" --what "${hotfix ? "hotfix" : "release"} website ${String(head).slice(0, 8)}" -- ${command}`;
}

export function format(s) {
  const L = [];
  L.push(`RELEASE SUMMARY · ${s.target}${s.hotfix ? " (hotfix)" : ""} · generated ${s.generatedAt} by release-summary.mjs`);
  L.push(`Version: ${s.versionLine} · commit ${short(s.head)}`);
  L.push(`Status: ${s.blockers.length ? `blocked by ${s.blockers.length} item(s)` : "ready to ship"}`);
  if (s.target === "web") L.push(`Production address: ${s.url || "(not set: web.url in gloop.config.json)"}`);
  L.push(`Gate scope: ${s.level} (${s.reasons.join("; ")})`);
  L.push("Checks:");
  for (const c of s.checks) L.push(`  ${c.ok ? "ok     " : "BLOCKED"} ${c.id}: ${c.detail}`);
  L.push(`Changes since ${s.baseLabel || "the beginning (first release)"} (${s.groups.reduce((n, g) => n + g.items.length, 0)} commit(s) that touch ${s.target} or shared paths such as backend, docs and tools):`);
  if (!s.groups.length) L.push("  (nothing unreleased)");
  for (const g of s.groups) { L.push(`  ${g.feature}`); for (const i of g.items) L.push(`    - ${i.subject} (${short(i.sha)})`); }
  L.push("Blockers:");
  if (!s.blockers.length) L.push("  (none)");
  for (const b of s.blockers) L.push(`  - ${b}`);
  if ((s.later || []).length) {
    L.push("Open, not blocking an upload to internal testers:");
    for (const b of s.later) L.push(`  - ${b}`);
  }
  L.push("Irreversible in this release:");
  if (!s.irreversible.length) L.push("  (nothing)");
  for (const x of s.irreversible) L.push(`  - ${x}`);
  L.push("By hand afterwards (owner):");
  if (!s.byHand.length) L.push("  (nothing)");
  for (const x of s.byHand) L.push(`  - ${x}`);
  L.push(`Consent: ${s.consent}`);
  L.push(`Verdict: ${s.blockers.length ? "no go" : "go"}`);
  return L.join("\n");
}

export function build(root, { target, ref = "HEAD", base = null, hotfix = false, blockers = [], now = today(), generatedAt = new Date().toISOString() } = {}) {
  const { config, rel } = loadProject(root);
  const facts = collect(root, { target, ref, base, hotfix });
  const result = evaluate(facts);
  const versions = readVersions(root, rel, facts.head);
  const v = versions[target];
  const versionLine = !v ? (target === "web" ? `web (no "version" in ${rel.versionFiles.web}: the release is identified by its commit and date)` : `${target} (no version found in ${rel.versionFiles[target] || "?"})`)
    : target === "ios" ? `ios ${v.version} (build number = the store's latest for ${v.version} + 1, decided at upload)`
      : target === "android" ? `android ${v.version} (versionCode ${v.build ?? "?"})` : `web ${v.version}`;

  const first = target === "web" ? !facts.plan.base : releaseTags(root, facts.head, target).length === 0;
  const steps = STEPS[target] || {};
  const extra = (config.release?.steps || {})[target] || {};
  const irreversible = [...(first ? steps.firstRelease || [] : []), ...(steps.irreversible || []), ...(extra.irreversible || [])];
  const byHand = [...(steps.byHand || []), ...(extra.byHand || [])];
  if (hotfix) byHand.unshift(`Agent, not owner: merge the hotfix back into ${facts.integrationRef || "the integration branch"} the same day.`);

  const main = mainCheckout(root);
  const checksFile = join(main, ".gloop", "store-checks.jsonl");
  const records = existsSync(checksFile) ? readFileSync(checksFile, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }) : [];
  const laneFile = target === "web" ? true : existsSync(join(root, rel.laneDirs[target] || "", "fastlane", "Fastfile"));
  const pending = pendingOwnerSteps(root);
  const owner = ownerSteps(pending.steps, target);
  const url = typeof config.web?.url === "string" && /^https:\/\/[^\s]+$/.test(config.web.url) ? config.web.url : null;
  const nightlyLog = join(main, ".gloop", "nightly", "nightly.log");
  const nightly = existsSync(nightlyLog) ? nightlyBlocker(readFileSync(nightlyLog, "utf8").trim().split("\n").at(-1)) : null;
  const all = [
    ...result.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}${c.fix ? ` → ${c.fix}` : ""}`),
    ...(pending.error ? [`owner steps could not be read: ${pending.error}. An unreadable list is not an empty list`] : []),
    ...owner.blocking,
    ...(target === "web" && !url ? ["the production address is not recorded, so nothing can verify the release: node <gloop skill>/scripts/gloop.mjs set web.url=https://<address>"] : []),
    ...storeBlockers({ target, laneFile, lastCheck: lastStoreCheck(records, target), maxAgeDays: rel.storeCheckMaxAgeDays, now }),
    ...(nightly ? [nightly] : []),
    ...blockers,
  ];
  const hasBackend = existsSync(join(root, "backend")) || (config.surfaces || []).includes("backend");
  const decisions = join(root, "docs", "decisions.md");
  // The owner's ruling is one line in docs/decisions.md in one exact form; the most recent one decides, so a
  // revocation wins over an older approval. The key alone, or a line that merely mentions it, is not a ruling,
  // and neither is a line dated after today or with a date that is not in the calendar.
  const latest = existsSync(decisions) ? rulingOf(readFileSync(decisions, "utf8")) : null;
  const ruling = latest && latest.state === "approved" ? latest.line : null;
  const rulingRecorded = Boolean(ruling);
  const rulingRevoked = latest && latest.state === "revoked" ? latest.line : null;
  const rulingRefused = latest && latest.state === "refused" ? `\`${latest.line}\` ${latest.problem}` : null;
  const summary = {
    target, hotfix, generatedAt, head: facts.head, versionLine, level: facts.level, reasons: facts.plan.reasons,
    checks: result.checks, baseLabel: facts.baseLabel, commitCount: facts.commitCount, groups: groupByFeature(facts.commits.filter((c) => !c.files.length || c.files.some((f) => forTarget(f, target, rel)))),
    blockers: all, later: owner.later, irreversible, byHand, first, url, tree: facts.tree, baseCommit: facts.baseCommit,
  };
  const who = { target, head: facts.head, go: all.length === 0, hotfix, ledgerInstalled: facts.ledger.installed, hasBackend, autoWeb: rel.webAutoRelease === true, rulingRecorded, rulingRevoked, rulingRefused };
  summary.auto = target === "web" ? webAuto(who) : { auto: false, why: "store uploads always need the owner's go" };
  if (summary.auto.auto) summary.auto.ruling = ruling;
  summary.consent = consent(who);
  return summary;
}

/** → { steps, error }. Fails closed: a missing script, a missing docs/setup.md, a non-zero exit or output that
 *  is not the expected JSON is an error, never "no open steps". */
export function pendingOwnerSteps(root) {
  const script = join(root, "tools", "gloop", "setup.mjs");
  if (!existsSync(script)) return { steps: [], error: "tools/gloop/setup.mjs is missing (piece `core`)" };
  if (!existsSync(join(root, "docs", "setup.md"))) return { steps: [], error: "docs/setup.md is missing" };
  const r = spawnSync(process.execPath, [script, "pending", "--json"], { cwd: root, encoding: "utf8" });
  const said = (r.stderr || r.stdout || "").trim().split("\n")[0].slice(0, 200);
  if (r.status !== 0) return { steps: [], error: `setup.mjs pending exited ${r.status ?? "on a signal"}: ${said || "no output"}` };
  try {
    const j = JSON.parse(r.stdout);
    const steps = Array.isArray(j) ? j : j && Array.isArray(j.steps) ? j.steps : null;
    if (!steps || steps.some((x) => !x || typeof x.id !== "string")) return { steps: [], error: "setup.mjs pending --json did not print a list of steps" };
    return { steps, error: null };
  } catch { return { steps: [], error: `setup.mjs pending --json printed something that is not JSON: ${said || "nothing"}` }; }
}

function main(argv) {
  const o = parseArgs(argv, { "--target": "value", "--ref": "value", "--base": "value", "--hotfix": "bool", "--blocker": "list", "--json": "bool" }, USAGE);
  if (o._.length || !TARGETS.includes(o.target)) { console.error(USAGE); return 2; }
  const root = repoRoot();
  const s = build(root, { target: o.target, ref: o.ref || "HEAD", base: o.base, hotfix: o.hotfix, blockers: o.blocker || [] });
  const text = format(s);
  try {
    const dir = join(mainCheckout(root), ".gloop", "release");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${o.target}.txt`), `${text}\n`);
  } catch { /* the record is a convenience; the printed summary is the result */ }
  console.log(o.json ? JSON.stringify(s, null, 2) : text);
  return s.blockers.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`release-summary: ${e.message}`); process.exit(1); }
}
