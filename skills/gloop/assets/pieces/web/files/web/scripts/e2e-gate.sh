# gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
# End-to-end gate for the website: production build -> serve it on a free port -> prove the server is this build
# -> Playwright smoke -> stop whatever listens on the port.
#   bash web/scripts/e2e-gate.sh
# Never runs against the dev server (StrictMode and hot reload give false results).
# Missing node_modules or a missing browser is an error with the command to fix it, not a skip.
set -uo pipefail
# A gate reports to nobody: the framework's anonymous usage reporting is off for every build and server started here.
export NEXT_TELEMETRY_DISABLED=1
if [ "$#" -gt 0 ]; then echo "e2e-gate: unknown argument: $1" >&2; exit 2; fi
WEB="$(cd "$(dirname "$0")/.." && pwd)"
cd "${WEB}" || exit 1
die() { echo "e2e-gate: $*" >&2; exit 1; }

[ -d node_modules/next ] || die "web/node_modules is missing. Run: (cd web && npm ci)"
[ -d node_modules/@playwright/test ] || die "@playwright/test is not installed. Run: (cd web && npm ci)"

# Variables inherited from the shell win over .env files in Next. Names listed in deploy.config.json "stripEnv"
# are removed so the build and the server see only what the project's env files say.
STRIP="$(node -e 'try{const r=JSON.parse(require("fs").readFileSync("deploy.config.json","utf8"));console.log((r.stripEnv||[]).join(" "))}catch{}')"
for name in ${STRIP}; do unset "${name}"; done

echo "e2e-gate: production build"
rm -rf .next
npm run build || die "build failed"
BUILD_ID="$(cat .next/BUILD_ID 2>/dev/null)"
[ -n "${BUILD_ID}" ] || die "no .next/BUILD_ID after the build"
[ -f public/version.json ] || die "the build did not write public/version.json"

PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
[ -n "${PORT}" ] || die "could not find a free port"
LOG=".next/e2e-server.log"

listeners() {
  if command -v lsof >/dev/null 2>&1; then lsof -nP -ti "tcp:${PORT}" -sTCP:LISTEN 2>/dev/null
  elif command -v ss >/dev/null 2>&1; then ss -Hltnp "sport = :${PORT}" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p'
  else echo "e2e-gate: need lsof or ss to see who listens on the port" >&2; return 1
  fi
}
SRV=""
cleanup() {
  local pids
  # Stop the process that holds the port, not only the one we started: a wrapper can leave its child behind.
  pids="$(listeners)"
  # shellcheck disable=SC2086
  [ -n "${pids}" ] && kill ${pids} 2>/dev/null
  [ -n "${SRV}" ] && kill "${SRV}" 2>/dev/null
  wait 2>/dev/null
}
trap cleanup EXIT
trap 'exit 143' INT TERM

echo "e2e-gate: serving build ${BUILD_ID} on port ${PORT}"
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "${PORT}" > "${LOG}" 2>&1 &
SRV=$!
BASE="http://127.0.0.1:${PORT}"
i=0
until curl -fsS -o /dev/null "${BASE}/version.json" 2>/dev/null; do
  i=$((i + 1))
  kill -0 "${SRV}" 2>/dev/null || { tail -20 "${LOG}" >&2; die "the server exited before it answered"; }
  [ "${i}" -lt 120 ] || { tail -20 "${LOG}" >&2; die "the server did not answer within 60 seconds"; }
  sleep 0.5
done

# Identity: the listener is the process started here, it serves this build's assets, and its version.json is the one just written.
# No -q: under pipefail an early grep exit can fail the pipe (SIGPIPE in the writer) and read as "not ours".
listeners | grep -x "${SRV}" >/dev/null || die "port ${PORT} is held by another process (a leftover server); not testing against it"
CODE="$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/_next/static/${BUILD_ID}/_buildManifest.js")"
[ "${CODE}" = "200" ] || die "the server on port ${PORT} does not serve build ${BUILD_ID} (asset returned ${CODE})"
SERVED="$(curl -fsS "${BASE}/version.json")"
[ "${SERVED}" = "$(cat public/version.json)" ] || die "served version.json differs from the one this build wrote"
echo "e2e-gate: server is build ${BUILD_ID}"

BASE_URL="${BASE}" node node_modules/@playwright/test/cli.js test
RESULT=$?
if [ "${RESULT}" -ne 0 ]; then
  echo "e2e-gate: Playwright failed (exit ${RESULT}). If a browser is missing: (cd web && npx playwright install chromium)" >&2
  exit "${RESULT}"
fi
echo "e2e-gate: green"
