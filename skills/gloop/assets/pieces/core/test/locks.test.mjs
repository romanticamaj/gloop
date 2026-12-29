// Protects: two runs never share a device or a heavy build, a busy lock is never taken by force, and a dead run's lock does not block the next one.
// Scope: with-locks.sh with short waits in a private lock directory; real processes, no devices.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENV, project, sh, tempDir } from "./helpers.mjs";

const root = project();
const WL = "bash tools/gloop/with-locks.sh";
const fresh = () => ({ GLOOP_LOCK_DIR: tempDir("gloop-locks-") });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lstart = (pid) => sh(root, `ps -o lstart= -p ${pid}`).out.replace(/\n$/, "");   // exactly as with-locks.sh records it

test("machine-* locks are machine-wide; other names are scoped by the project slug", () => {
  const env = fresh();
  assert.equal(sh(root, `${WL} --path machine-heavy-build`, env).out.trim(), join(env.GLOOP_LOCK_DIR, "machine-heavy-build.lock"));
  assert.equal(sh(root, `${WL} --path sim-phone`, env).out.trim(), join(env.GLOOP_LOCK_DIR, "acme--sim-phone.lock"));
  const other = project("other-app");
  assert.equal(sh(other, `${WL} --path sim-phone`, env).out.trim(), join(env.GLOOP_LOCK_DIR, "other-app--sim-phone.lock"));
});

test("holds every lock while the command runs, returns its exit code, releases afterwards", () => {
  const env = fresh();
  const r = sh(root, `${WL} sim-phone machine-heavy-build -- bash -c 'ls "\${GLOOP_LOCK_DIR}"; cat "\${GLOOP_LOCK_DIR}/acme--sim-phone.lock/owner"; exit 7'`, env);
  assert.equal(r.code, 7);
  assert.match(r.out, /acme--sim-phone\.lock/);
  assert.match(r.out, /machine-heavy-build\.lock/);
  assert.match(r.out, /pid=\d+/);
  assert.deepEqual(readdirSync(env.GLOOP_LOCK_DIR), []);
});

test("all or nothing: when one lock is busy the others are released, and it exits 75 without running", () => {
  const env = fresh();
  mkdirSync(join(env.GLOOP_LOCK_DIR, "machine-heavy-build.lock"));   // held by hand: no owner file, never reclaimed
  const r = sh(root, `${WL} --wait 2 --poll 1 sim-phone machine-heavy-build -- touch ran.txt`, env);
  assert.equal(r.code, 75);
  assert.match(r.err, /machine-heavy-build\.lock is held/);
  assert.ok(!existsSync(join(root, "ran.txt")));
  assert.deepEqual(readdirSync(env.GLOOP_LOCK_DIR), ["machine-heavy-build.lock"], "sim-phone was given back; the hand-made lock is untouched");
});

test("a lock whose owner is alive is never taken", () => {
  const env = fresh();
  const dir = join(env.GLOOP_LOCK_DIR, "acme--sim-phone.lock");
  mkdirSync(dir);
  writeFileSync(join(dir, "owner"), `pid=${process.pid}\nstart=${lstart(process.pid)}\npgid=\ncmd=test\ncwd=${root}\nat=now\n`);
  assert.equal(sh(root, `${WL} --wait 1 --poll 1 sim-phone -- true`, env).code, 75);
  assert.ok(existsSync(join(dir, "owner")));
});

test("a stale lock (owner pid gone) is reclaimed and the command runs", () => {
  const env = fresh();
  const dir = join(env.GLOOP_LOCK_DIR, "acme--sim-phone.lock");
  mkdirSync(dir);
  writeFileSync(join(dir, "owner"), "pid=999999\nstart=Thu Jan  1 00:00:00 1970\npgid=999999\ncmd=dead run\ncwd=/nowhere\nat=long ago\n");
  const r = sh(root, `${WL} --wait 1 --poll 1 sim-phone -- echo ran`, env);
  assert.equal(r.code, 0, r.all);
  assert.match(r.err, /reclaimed stale lock/);
  assert.match(r.out, /ran/);
  assert.deepEqual(readdirSync(env.GLOOP_LOCK_DIR), []);
});

test("a nested with-locks.sh reuses the locks the outer one holds instead of blocking on itself", () => {
  const env = fresh();
  const r = sh(root, `${WL} sim-phone -- ${WL} --wait 1 --poll 1 sim-phone machine-heavy-build -- echo inner`, env);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /inner/);
  assert.deepEqual(readdirSync(env.GLOOP_LOCK_DIR), []);
});

test("a background process the command leaves behind is stopped before the lock is released", async () => {
  const env = fresh();
  const pidFile = join(tempDir(), "pid");
  const r = sh(root, `${WL} sim-phone -- bash -c 'sleep 300 & echo \${!} > ${pidFile}; exit 0'`, env);
  assert.equal(r.code, 0);
  await sleep(300);
  const pid = readFileSync(pidFile, "utf8").trim();
  assert.notEqual(sh(root, `kill -0 ${pid}`).code, 0, "the orphan is gone");
});

test("TERM stops the whole process tree and then releases the locks (exit 130)", async () => {
  const env = fresh();
  const pidFile = join(tempDir(), "pid");
  const child = spawn("bash", ["tools/gloop/with-locks.sh", "sim-phone", "--", "bash", "-c", `echo \${$} > ${pidFile}; sleep 300`], { cwd: root, env: { ...ENV, ...env }, stdio: "ignore" });
  const done = new Promise((r) => child.on("exit", (code) => r(code)));
  for (let i = 0; i < 50 && !existsSync(pidFile); i += 1) await sleep(100);
  assert.ok(existsSync(join(env.GLOOP_LOCK_DIR, "acme--sim-phone.lock")));
  child.kill("SIGTERM");
  assert.equal(await done, 130);
  assert.notEqual(sh(root, `kill -0 ${readFileSync(pidFile, "utf8").trim()}`).code, 0, "the command was stopped");
  assert.deepEqual(readdirSync(env.GLOOP_LOCK_DIR), []);
});

test("SIGKILL of with-locks.sh itself: the guard stops the command and frees the lock", async () => {
  const env = fresh();
  const pidFile = join(tempDir(), "pid");
  const child = spawn("bash", ["tools/gloop/with-locks.sh", "sim-phone", "--", "bash", "-c", `echo \${$} > ${pidFile}; sleep 300`], { cwd: root, env: { ...ENV, ...env }, stdio: "ignore" });
  for (let i = 0; i < 50 && !existsSync(pidFile); i += 1) await sleep(100);
  await sleep(300);
  child.kill("SIGKILL");
  let freed = false;
  for (let i = 0; i < 80 && !freed; i += 1) { await sleep(100); freed = readdirSync(env.GLOOP_LOCK_DIR).length === 0; }
  assert.ok(freed, "the lock is released by the guard");
  assert.notEqual(sh(root, `kill -0 ${readFileSync(pidFile, "utf8").trim()}`).code, 0, "the command was stopped by the guard");
});

test("unknown flags, bad lock names and a missing command exit 2", () => {
  const env = fresh();
  assert.equal(sh(root, `${WL} --force a -- true`, env).code, 2);
  assert.equal(sh(root, `${WL} a b`, env).code, 2);
  assert.equal(sh(root, `${WL} 'Bad Name' -- true`, env).code, 2);
  assert.equal(sh(root, `${WL} --wait soon a -- true`, env).code, 2);
  rmSync(join(root, "ran.txt"), { force: true });
});

test("the lock directory is this user's own: default under the home directory with mode 0700; a symlink or a directory others can write is refused", async () => {
  const home = tempDir("gloop-home-");
  const tmp = tempDir("gloop-tmp-");
  const env = { ...ENV, HOME: home, TMPDIR: tmp };
  delete env.GLOOP_LOCK_DIR;
  const wl = (script, e = env) => { const r = spawnSync("bash", ["-c", script], { cwd: root, env: e, encoding: "utf8" }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  assert.equal(wl(`${WL} --path machine-heavy-build`).out.trim(), join(home, ".gloop", "locks", "machine-heavy-build.lock"));
  const r = wl(`${WL} sim-phone -- true`);
  assert.equal(r.code, 0, r.err);
  assert.equal(statSync(join(home, ".gloop", "locks")).mode & 0o777, 0o700);
  assert.ok(!existsSync("/tmp/gloop-locks/acme--sim-phone.lock"), "nothing is taken under the shared /tmp");
  // The done flag lives in a private directory, which the guard removes when it exits.
  await sleep(2500);
  assert.deepEqual(readdirSync(tmp).filter((n) => n.startsWith("gloop-locks-done")), []);
  assert.deepEqual(readdirSync(join(home, ".gloop", "locks")), []);
  // A symlink planted where the lock directory goes is not followed.
  const target = tempDir("gloop-target-");
  const planted = tempDir("gloop-home-");
  mkdirSync(join(planted, ".gloop"));
  symlinkSync(target, join(planted, ".gloop", "locks"));
  let bad = wl(`${WL} sim-phone -- touch ran.txt`, { ...env, HOME: planted });
  assert.equal(bad.code, 2);
  assert.match(bad.err, /is a symlink; refusing to use it/);
  assert.deepEqual(readdirSync(target), []);
  // A directory other users can write (the old /tmp/gloop-locks was mode 1777) is refused, and its mode is left alone.
  const shared = tempDir("gloop-shared-");
  chmodSync(shared, 0o1777);
  bad = wl(`${WL} sim-phone -- touch ran.txt`, { ...env, GLOOP_LOCK_DIR: shared });
  assert.equal(bad.code, 2);
  assert.match(bad.err, /can be written by other users; refusing to use it/);
  assert.equal(statSync(shared).mode & 0o7777, 0o1777, "an existing directory is never chmod-ed");
  assert.ok(!existsSync(join(root, "ran.txt")));
});
