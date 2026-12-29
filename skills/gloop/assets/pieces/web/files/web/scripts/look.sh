# gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
# Look at the site the way users will get it: production build, served on a free port, one screenshot per path.
#   bash web/scripts/look.sh <out-dir> [<path> …]        default path: /
#   LOOK_VIEWPORT=390,844 bash web/scripts/look.sh shots / /pricing      (phone-sized; default 1280,800)
# Writes <out-dir>/<path with / as _>-<width>x<height>.png ("/" is home) and stops the server. It is for looking, not a gate: it asserts nothing.
# Never the dev server, for the same reason as e2e-gate.sh.
set -uo pipefail
# Looking at the site reports to nobody: the framework's anonymous usage reporting is off here too.
export NEXT_TELEMETRY_DISABLED=1
die() { echo "look: $*" >&2; exit 1; }
[ $# -ge 1 ] || { echo "usage: look.sh <out-dir> [<path> …]" >&2; exit 2; }
case "${1}" in -*) echo "usage: look.sh <out-dir> [<path> …]" >&2; exit 2 ;; esac
OUT="$(mkdir -p "${1}" && cd "${1}" && pwd)" || die "cannot create ${1}"
shift
[ $# -gt 0 ] || set -- /
for p in "$@"; do case "${p}" in /*) ;; *) echo "look: a path starts with /: ${p}" >&2; exit 2 ;; esac; done
WEB="$(cd "$(dirname "$0")/.." && pwd)"
cd "${WEB}" || exit 1
[ -d node_modules/next ] && [ -d node_modules/@playwright/test ] || die "web/node_modules is missing. Run: (cd web && npm ci)"
VIEWPORT="${LOOK_VIEWPORT:-1280,800}"
case "${VIEWPORT}" in *[!0-9,]*|,*|*,|*,*,*) die "LOOK_VIEWPORT is <width>,<height>" ;; *,*) ;; *) die "LOOK_VIEWPORT is <width>,<height>" ;; esac

npm run build >/dev/null || die "build failed (run: npm --prefix web run build)"
PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "${PORT}" >.next/look-server.log 2>&1 &
SRV=$!
trap 'kill "${SRV}" 2>/dev/null; wait 2>/dev/null' EXIT
trap 'exit 143' INT TERM
i=0
until curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/version.json" 2>/dev/null; do
  i=$((i + 1))
  kill -0 "${SRV}" 2>/dev/null || die "the server exited before it answered (web/.next/look-server.log)"
  [ "${i}" -lt 120 ] || die "the server did not answer within 60 seconds"
  sleep 0.5
done
for p in "$@"; do
  name="$(printf '%s' "${p#/}" | tr '/?&=' '____')"; [ -n "${name}" ] || name="home"
  # The viewport is part of the name, so a desktop and a phone shot of one page never overwrite each other.
  name="${name}-${VIEWPORT/,/x}"
  node node_modules/@playwright/test/cli.js screenshot --full-page --viewport-size "${VIEWPORT}" "http://127.0.0.1:${PORT}${p}" "${OUT}/${name}.png" >/dev/null 2>&1 \
    || die "no screenshot of ${p}. If a browser is missing: (cd web && npx playwright install chromium)"
  echo "${OUT}/${name}.png"
done
