#!/usr/bin/env node
// gloop-engine
// Two rules that turn lessons into tests:
//   1. A commit (or PR) whose subject starts with `fix` touches a test file, or carries a
//      `No-Test-Reason: <why>` trailer, or changes only files that select no gate (docs, ops), or is covered by
//      a later commit in the range that touches a test and carries `Covers-Fix: <sha>` (for a pushed commit whose
//      message can no longer change). The rule itself is untestedFixes in lib.mjs; the release check uses the same one.
//   2. A test file starts with two comment lines: what it protects, then its scope.
//        // Protects: <the behaviour or incident this test guards>
//        // Scope: <what it covers and what it does not>
//   node tools/gloop/commit-check.mjs [--base <ref>] [--head <ref>] [--pr-title "<title>"]   commits in base..head
//   node tools/gloop/commit-check.mjs --message-file <file>      one commit being made (commit-msg hook): staged files
//   node tools/gloop/commit-check.mjs --headers                  every test file in the repo
// Test files and the header pattern come from gloop.config.json (tests.patterns, tests.headerFiles,
// tests.headerPattern). Exit: 0 ok · 1 a rule is broken · 2 usage error.
// Prevents: fixes that land without a test, so the same bug returns; tests nobody can tell the purpose of.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fail, git, hasNoTestReason, integrationBase, isFixSubject, isInertPath, listFiles, loadConfig, matchAny, matchGlob, parseArgs, readJson, repoRoot, testPatterns, tryGit, untestedFixes } from "./lib.mjs";

const USAGE = 'usage: node tools/gloop/commit-check.mjs [--base <ref>] [--head <ref>] [--pr-title "<title>"] | --message-file <file> | --headers';
const args = parseArgs(process.argv.slice(2), { "--base": "value", "--head": "value", "--pr-title": "value", "--message-file": "value", "--headers": "bool" }, USAGE);
if (args._.length) fail(`unexpected argument ${args._[0]}\n${USAGE}`);
if (args.headers && (args.base || args.head || args.prTitle || args.messageFile)) fail(`--headers takes no other flag\n${USAGE}`);
if (args.messageFile && (args.base || args.head || args.prTitle)) fail(`--message-file takes no other flag\n${USAGE}`);

const root = repoRoot();
const config = loadConfig(root);
const t = config.tests || {};
const PATTERNS = testPatterns(config);
const HEADER_FILES = t.headerFiles || ["**/*.test.*", "**/*.spec.*", "**/*Test.kt", "**/*Tests.kt", "**/*Test.swift", "**/*Tests.swift", "**/*.test.sh"];
const HEADER = new RegExp(t.headerPattern || "^\\s*(//|#|--|/\\*+|\\*)\\s*(Protects|保護)\\s*[:：]\\s*\\S");
const COMMENT = /^\s*(\/\/|#|--|\/\*+|\*)\s*\S/;
const isTest = (f) => matchAny(f, PATTERNS);
const isFix = isFixSubject;
const hasReason = hasNoTestReason;
const gatesDoc = readJson(join(root, "gates.json"), null);
const inert = (f) => Boolean(gatesDoc && Array.isArray(gatesDoc.paths)) && isInertPath(gatesDoc, f);
const problems = [];

function checkHeader(file, text) {
  if (!HEADER_FILES.some((p) => matchGlob(p, file))) return;
  const lines = text.split(/\r?\n/);
  if (lines[0] && lines[0].startsWith("#!")) lines.shift();
  if (lines[0] && lines[0].includes("gloop-engine")) lines.shift();
  if (!HEADER.test(lines[0] || "") || !COMMENT.test(lines[1] || "")) problems.push(`${file}: a test file starts with two comment lines, "Protects: …" then its scope`);
}

if (args.headers) {
  for (const f of listFiles(root)) checkHeader(f, readFileSync(join(root, f), "utf8"));
} else if (args.messageFile) {
  if (!existsSync(args.messageFile)) fail(`message file ${args.messageFile} does not exist`);
  const message = readFileSync(args.messageFile, "utf8").split("\n").filter((l) => !l.startsWith("#")).join("\n");
  const staged = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"], { cwd: root }).split("\n").filter(Boolean);
  if (untestedFixes([{ sha: "", subject: message.split("\n")[0], body: message, files: staged }], { testPatterns: PATTERNS, inert }).length) problems.push("this fix commit touches no test file; add the test that would have caught it, or a `No-Test-Reason: <why>` trailer");
  for (const f of staged) if (existsSync(join(root, f))) checkHeader(f, readFileSync(join(root, f), "utf8"));
} else {
  const head = args.head || "HEAD";
  for (const ref of [args.base, args.head].filter(Boolean)) if (!tryGit(["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd: root }).ok) fail(`${ref} is not a commit`);
  if (!args.head && !tryGit(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: root }).ok) { console.log("commit-check: no commits yet; nothing to check"); process.exit(0); }
  let base = args.base;
  if (!base) { const found = integrationBase(root, config); base = found && found.base; }
  if (!base) { console.log("commit-check: no integration branch to compare with; nothing to check"); process.exit(0); }
  const commits = git(["rev-list", "--no-merges", `${base}..${head}`], { cwd: root }).split("\n").filter(Boolean);
  let rangeReason = false;
  const list = commits.reverse().map((sha) => {
    const message = git(["log", "-1", "--format=%B", sha], { cwd: root });
    if (hasReason(message)) rangeReason = true;
    return { sha, subject: message.split("\n")[0], body: message, files: git(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", sha], { cwd: root }).split("\n").filter(Boolean) };
  });
  for (const c of untestedFixes(list, { testPatterns: PATTERNS, inert })) problems.push(`${c.sha.slice(0, 10)} "${c.subject}": a fix touches a test file, or carries a No-Test-Reason trailer, or a later commit with a test carries Covers-Fix: ${c.sha.slice(0, 10)}`);
  const changed = git(["diff", "--name-only", "--diff-filter=ACMR", `${base}...${head}`], { cwd: root }).split("\n").filter(Boolean);
  if (args.prTitle && isFix(args.prTitle) && !changed.some(isTest) && !rangeReason) problems.push(`PR "${args.prTitle}": a fix touches a test file, or one of its commits carries a No-Test-Reason trailer`);
  for (const f of changed) { const blob = tryGit(["show", `${head}:${f}`], { cwd: root }); if (blob.ok) checkHeader(f, blob.out); }
}

if (problems.length) { console.log(`commit-check: ${problems.length} problem(s)\n  ${problems.join("\n  ")}`); process.exit(1); }
console.log("commit-check: ok");
