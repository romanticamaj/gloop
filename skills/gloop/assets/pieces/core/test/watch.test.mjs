// Protects: a stuck command is killed and retried once instead of being waited on for hours; a real failure is never retried.
// Scope: watch.sh with stall times of a few seconds and plain shell commands; no builds, no devices.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { count, project, sh } from "./helpers.mjs";

const root = project();
const W = "bash tools/gloop/watch.sh";
const log = (name) => join(root, ".gloop", "logs", `${name}.log`);

test("passes the command's exit code through and captures its output in the log", () => {
  assert.equal(sh(root, `${W} --name ok --log ${log("ok")} -- bash -c 'echo out; echo err >&2'`).code, 0);
  assert.match(readFileSync(log("ok"), "utf8"), /out\nerr/);
  assert.equal(sh(root, `${W} --name red --log ${log("red")} -- bash -c 'echo run >> .gloop/red-count; exit 5'`).code, 5);
  assert.equal(count(root, ".gloop/red-count"), 1, "a command that fails by itself is not retried");
  assert.ok(!existsSync(`${log("red")}.hang`));
});

test("no output and no CPU for --stall seconds: killed, cleanup run, retried once, then exit 124", () => {
  const r = sh(root, `${W} --name stuck --log ${log("stuck")} --stall 2 --on-hang 'echo cleaned >> .gloop/cleanup' -- bash -c 'echo run >> .gloop/stuck-count; echo \${$} >> .gloop/stuck-pids; sleep 300'`);
  assert.equal(r.code, 124);
  assert.equal(count(root, ".gloop/stuck-count"), 2);
  assert.equal(count(root, ".gloop/cleanup"), 2, "cleanup runs after every hang");
  assert.equal(readFileSync(`${log("stuck")}.hang`, "utf8").trim(), "2");
  for (const pid of readFileSync(join(root, ".gloop/stuck-pids"), "utf8").trim().split("\n")) assert.notEqual(sh(root, `kill -0 ${pid}`).code, 0, "the stuck process is gone");
  const hangs = readFileSync(join(root, ".gloop", "hangs.log"), "utf8");
  assert.match(hangs, /## .* \| stuck \| attempt 1 \| no output and no CPU use/);
  assert.match(sh(root, `${W} --report`).out, /2 stuck/);
});

test("the whole process group is killed, children included", () => {
  const r = sh(root, `${W} --name tree --log ${log("tree")} --stall 2 --retries 0 -- bash -c 'sleep 301 & echo \${!} > .gloop/child-pid; wait'`);
  assert.equal(r.code, 124);
  assert.notEqual(sh(root, `kill -0 $(cat .gloop/child-pid)`).code, 0);
});

test("a command that is quiet but uses CPU is working, not stuck", () => {
  const r = sh(root, `${W} --name busy --log ${log("busy")} --stall 3 -- bash -c 'end=$(( $(date +%s) + 7 )); while [ $(date +%s) -lt \${end} ]; do :; done'`);
  assert.equal(r.code, 0, r.all);
  assert.ok(!existsSync(`${log("busy")}.hang`));
});

test("a command that keeps printing is working, not stuck", () => {
  const r = sh(root, `${W} --name chatty --log ${log("chatty")} --stall 4 -- bash -c 'for i in 1 2 3 4 5 6 7 8; do echo tick; sleep 1; done'`);
  assert.equal(r.code, 0, r.all);
});

test("--max bounds the total time even when the command stays busy", () => {
  const r = sh(root, `${W} --name long --log ${log("long")} --stall 60 --max 2 --retries 0 -- bash -c 'while :; do echo tick; sleep 1; done'`);
  assert.equal(r.code, 124);
  assert.match(r.err, /total time passed 2 s/);
});

test("unknown arguments and missing required ones exit 2", () => {
  assert.equal(sh(root, `${W} --name x --log ${log("x")} --fast -- true`).code, 2);
  assert.equal(sh(root, `${W} --name x -- true`).code, 2);
  assert.equal(sh(root, `${W} --name x --log ${log("x")}`).code, 2);
  assert.equal(sh(root, `${W} --name x --log ${log("x")} --stall soon -- true`).code, 2);
});
