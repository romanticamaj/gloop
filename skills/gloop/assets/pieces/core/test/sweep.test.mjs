// Protects: orphaned test processes of this repo are found and stopped; processes of other projects are never touched.
// Scope: sweep-stale.sh against `sleep` processes started by the test, matched through GLOOP_SWEEP_PATTERN; no builds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { project, sh, tempDir } from "./helpers.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function start(cwd, seconds) {
  const child = spawn("sleep", [String(seconds)], { cwd, stdio: "ignore", detached: true });
  child.unref();
  return child.pid;
}

test("an orphan (working directory removed) inside the repo is listed, and stopped only with --kill", async () => {
  const root = project();
  const gone = join(root, ".gloop", "worktrees", "old");
  mkdirSync(gone, { recursive: true });
  const orphan = start(gone, 871);
  const outside = start(tempDir(), 871);
  const busy = start(root, 871);   // inside the repo, directory present, young: not stale
  await sleep(300);
  rmSync(gone, { recursive: true });
  const env = { GLOOP_SWEEP_PATTERN: "sleep 871", GLOOP_SWEEP_ROOT: root };
  let r = sh(root, "bash tools/gloop/sweep-stale.sh", env);
  assert.equal(r.code, 0);
  assert.match(r.out, new RegExp(`stale: pid ${orphan} \\| working directory is gone`));
  assert.ok(!r.out.includes(`pid ${outside} `) && !r.out.includes(`pid ${busy} `));
  assert.ok(alive(orphan), "listing does not kill");
  r = sh(root, "bash tools/gloop/sweep-stale.sh --kill", env);
  assert.match(r.out, /stopped/);
  await sleep(300);
  assert.ok(!alive(orphan));
  assert.ok(alive(outside), "another project's process is untouched");
  assert.ok(alive(busy), "a live process in an existing directory is untouched");
  process.kill(outside); process.kill(busy);
});

test("a process that ran long with no CPU use is stale; the age limit is respected", async () => {
  const root = project();
  const pid = start(root, 872);
  await sleep(1200);
  const base = { GLOOP_SWEEP_PATTERN: "sleep 872", GLOOP_SWEEP_ROOT: root, GLOOP_STALE_SAMPLE: "1" };
  assert.match(sh(root, "bash tools/gloop/sweep-stale.sh", { ...base, GLOOP_STALE_MIN: "60" }).out, /no stale test processes/);
  assert.match(sh(root, "bash tools/gloop/sweep-stale.sh", { ...base, GLOOP_STALE_MIN: "0" }).out, new RegExp(`stale: pid ${pid} \\| running for .* no CPU use`));
  process.kill(pid);
});

test("unknown flags exit 2", () => {
  const root = project();
  assert.equal(sh(root, "bash tools/gloop/sweep-stale.sh --all").code, 2);
});

test("a stale-looking process that runs under a live gate (with-locks.sh, watch.sh) is left to that gate's watchdog", async () => {
  const root = project();
  const gone = join(root, ".gloop", "worktrees", "gate");
  mkdirSync(gone, { recursive: true });
  const bin = tempDir("gloop-fakegate-");
  writeFileSync(join(bin, "with-locks.sh"), `#!/usr/bin/env bash\ncd "${gone}" && sleep 873\n`);
  const gate = spawn("bash", [join(bin, "with-locks.sh")], { stdio: "ignore", detached: true });
  gate.unref();
  await sleep(500);
  rmSync(gone, { recursive: true });
  const env = { GLOOP_SWEEP_PATTERN: "sleep 873", GLOOP_SWEEP_ROOT: root };
  const r = sh(root, "bash tools/gloop/sweep-stale.sh --kill", env);
  assert.match(r.out, /kept: pid \d+ \| working directory is gone \(orphan\), but it runs under a live gate/);
  assert.ok(!/stopped/.test(r.out));
  const child = Number(r.out.match(/kept: pid (\d+)/)[1]);
  assert.ok(alive(child), "the gate's own process was killed");
  process.kill(-gate.pid, "SIGKILL");
});
