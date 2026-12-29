# gloop-engine ios@0.2.0 — do not edit here; fix it in the gloop skill
# Shared helpers for the iOS scripts. Source it: . "$(dirname "$0")/lib.sh"
# Runs on macOS bash 3.2. Always write ${var} (a bare $var followed by a non-ASCII character is misparsed).

SY_IOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SY_ROOT="$(cd "${SY_IOS_DIR}/../.." && pwd)"

# The untracked machine file. A git worktree does not have one, so fall back to the main checkout's.
sy_local_file() {
  if [ -f "${SY_ROOT}/gloop.local.json" ]; then echo "${SY_ROOT}/gloop.local.json"; return 0; fi
  local common
  common="$(git -C "${SY_ROOT}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [ -n "${common}" ] && [ -f "$(dirname "${common}")/gloop.local.json" ]; then
    echo "$(dirname "${common}")/gloop.local.json"; return 0
  fi
  echo "${SY_ROOT}/gloop.local.json"
}

# sy_json <file> <dotted.key> [default]  ->  prints the value, or the default when missing or empty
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

# Refuse to start a long build on a nearly full disk (one DerivedData is several GB).
sy_disk_check() {
  local floor="${GLOOP_MIN_FREE_GB:-10}" free
  free="$(df -g "${SY_ROOT}" | awk 'NR==2 {print $4}')"
  if [ -n "${free}" ] && [ "${free}" -lt "${floor}" ]; then
    sy_die "only ${free} GB free on the disk, below the floor of ${floor} GB (GLOOP_MIN_FREE_GB). Free space first."
  fi
}

# One DerivedData for every checkout and worktree of this project. Gates hold the machine-heavy-build lock, so
# two gate runs never build into it at once; a script started by hand takes no lock (do not run one beside a gate).
sy_derived_data() {
  if [ -n "${GLOOP_DERIVED_DATA:-}" ]; then echo "${GLOOP_DERIVED_DATA}"; return 0; fi
  local configured slug
  configured="$(sy_local iosDerivedData)"
  if [ -n "${configured}" ]; then echo "${configured}"; return 0; fi
  slug="$(sy_config slug "$(basename "${SY_ROOT}")")"
  echo "${HOME}/Library/Developer/Xcode/DerivedData/${slug}-shared"
}

# The app's bundle id, read from the one place that defines it. `$(GLOOP_ID_SUFFIX)` in that value is the
# part a device build adds (see sy_device_suffix); it is left out here.
sy_bundle() {
  sed -n 's/^[[:space:]]*PRODUCT_BUNDLE_IDENTIFIER:[[:space:]]*"\{0,1\}\([^"[:space:]]*\)"\{0,1\}[[:space:]]*$/\1/p' "${SY_IOS_DIR}/project.yml" \
    | sed 's/\$(GLOOP_ID_SUFFIX)//' | grep -v '\.uitests$' | head -1
}

# What a build for a real device adds to the bundle id, so the test build is an app of its own beside the one
# the owner uses: it does not replace that app, and the tests' reset does not wipe its data. Empty only when
# the owner chose that (iosDeviceReplaceApp is true in gloop.local.json).
sy_device_suffix() {
  if [ "$(sy_owner_local iosDeviceReplaceApp)" = "true" ]; then echo ""; else echo ".dev"; fi
}
