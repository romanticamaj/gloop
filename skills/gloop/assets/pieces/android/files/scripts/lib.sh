# gloop-engine android@0.2.0 — do not edit here; fix it in the gloop skill
# Shared helpers for the Android scripts. Source it: . "$(dirname "$0")/lib.sh"
# Runs on macOS bash 3.2 and Linux. Always write ${var}.

SY_ANDROID_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SY_ROOT="$(cd "${SY_ANDROID_DIR}/../.." && pwd)"

sy_local_file() {
  if [ -f "${SY_ROOT}/gloop.local.json" ]; then echo "${SY_ROOT}/gloop.local.json"; return 0; fi
  local common
  common="$(git -C "${SY_ROOT}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [ -n "${common}" ] && [ -f "$(dirname "${common}")/gloop.local.json" ]; then
    echo "$(dirname "${common}")/gloop.local.json"; return 0
  fi
  echo "${SY_ROOT}/gloop.local.json"
}
sy_json() {
  node -e '
    const fs = require("fs");
    const [file, key, fallback] = process.argv.slice(1);
    let v;
    try { v = key.split(".").reduce((o, p) => (o == null ? undefined : o[p]), JSON.parse(fs.readFileSync(file, "utf8"))); } catch { v = undefined; }
    process.stdout.write(v == null || v === "" || typeof v === "object" ? (fallback || "") : String(v));
  ' "${1}" "${2}" "${3:-}"
}
sy_local() { sy_json "$(sy_local_file)" "${1}" "${2:-}"; }
# A key that is the owner's decision (whether tests may put a build on a real device, and over which app) is
# read from the main checkout's machine file only: that is the file the guard keeps an agent from changing, and
# a file of that name written into a worktree does not count.
sy_git_here() {
  (
    for v in $(env | sed -n 's/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "${v}"; done
    git -C "${SY_ROOT}" "$@"
  )
}
# Is this folder, or one above it, a git checkout (whether or not git can read it)?
sy_under_git() {
  local d="${SY_ROOT}"
  while [ -n "${d}" ]; do
    if [ -e "${d}/.git" ]; then return 0; fi
    if [ "${d}" = "/" ]; then return 1; fi
    d="$(dirname "${d}")"
  done
  return 1
}
sy_owner_local() {
  # git is asked about this folder and nothing else: variables that point it at another repository are dropped.
  local common prefix
  common="$(sy_git_here rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  prefix="$(sy_git_here rev-parse --show-prefix 2>/dev/null || true)"
  if [ -n "${common}" ]; then sy_json "$(dirname "${common}")/${prefix}gloop.local.json" "${1}" "${2:-}"
  elif sy_under_git; then printf '%s' "${2:-}"   # a checkout git cannot read: nothing is switched on
  else sy_json "${SY_ROOT}/gloop.local.json" "${1}" "${2:-}"; fi
}
sy_config() { sy_json "${SY_ROOT}/gloop.config.json" "${1}" "${2:-}"; }
sy_die() { echo "error: ${1}" >&2; exit "${2:-1}"; }

# Android SDK: ANDROID_HOME, else androidSdk in gloop.local.json, else the platform's usual place.
sy_sdk() {
  if [ -n "${ANDROID_HOME:-}" ]; then echo "${ANDROID_HOME}"; return 0; fi
  local configured
  configured="$(sy_local androidSdk)"
  if [ -n "${configured}" ]; then echo "${configured}"; return 0; fi
  if [ -d "${HOME}/Library/Android/sdk" ]; then echo "${HOME}/Library/Android/sdk"; else echo "${HOME}/Android/Sdk"; fi
}
sy_adb() { "${GLOOP_ADB:-$(sy_sdk)/platform-tools/adb}" "$@"; }

# The application id, read from the one place that defines it.
sy_package() {
  sed -n 's/^[[:space:]]*applicationId[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "${SY_ANDROID_DIR}/app/build.gradle.kts" | head -1
}

# sy_timeout <seconds> <cmd…>: runs the command, kills it after the limit, returns 124 on timeout.
# (macOS has no `timeout`. adb against a frozen emulator never returns on its own.)
sy_timeout() {
  local limit="${1}"; shift
  "$@" &
  local pid=$! waited=0
  while kill -0 "${pid}" 2>/dev/null; do
    if [ "${waited}" -ge "${limit}" ]; then
      kill "${pid}" 2>/dev/null; sleep 1; kill -9 "${pid}" 2>/dev/null
      wait "${pid}" 2>/dev/null
      return 124
    fi
    sleep 1; waited=$((waited + 1))
  done
  wait "${pid}"
}

# sy_adb_install <serial> <apk> <log>: install with a time limit (GLOOP_ADB_INSTALL_TIMEOUT, default 300 s).
sy_adb_install() {
  local serial="${1}" apk="${2}" log="${3}" limit="${GLOOP_ADB_INSTALL_TIMEOUT:-300}" rc
  sy_timeout "${limit}" sy_adb -s "${serial}" install -r -t "${apk}" >>"${log}" 2>&1
  rc=$?
  if [ "${rc}" -eq 124 ]; then
    echo "adb install did not finish within ${limit} s: ${serial} is not responding (restart it: emu.sh kill, then emu.sh boot)" | tee -a "${log}" >&2
  fi
  return "${rc}"
}

sy_disk_check() {
  local floor="${GLOOP_MIN_FREE_GB:-5}" free
  free="$(df -Pk "${SY_ROOT}" | awk 'NR==2 {print int($4 / 1048576)}')"
  if [ -n "${free}" ] && [ "${free}" -lt "${floor}" ]; then
    sy_die "only ${free} GB free on the disk, below the floor of ${floor} GB (GLOOP_MIN_FREE_GB). Free space first."
  fi
}

# What a build for a real device adds to the application id, so the test build is an app of its own beside the
# one the owner uses: it does not replace that app, and the tests' reset does not wipe its data. Empty only
# when the owner chose that (androidDeviceReplaceApp is true in gloop.local.json).
sy_device_suffix() {
  if [ "$(sy_owner_local androidDeviceReplaceApp)" = "true" ]; then echo ""; else echo ".dev"; fi
}
