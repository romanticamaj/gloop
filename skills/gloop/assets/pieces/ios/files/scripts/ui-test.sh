# gloop-engine ios@0.1.0 — do not edit here; fix it in the gloop skill
# UI tests on the project's own simulator.
#   bash apps/ios/scripts/ui-test.sh phone
#   bash apps/ios/scripts/ui-test.sh tablet -only HomeUITests
#   bash apps/ios/scripts/ui-test.sh phone -only HomeUITests/testShowsInjectedToday
#
# What it guarantees:
#   - the Xcode project is regenerated first (a new test file that is not in the project runs 0 tests and
#     xcodebuild still prints success);
#   - one shared DerivedData for all checkouts (a copy per worktree fills the disk);
#   - the fixture server the tests talk to is this checkout's, on this runner's own port;
#   - exit 1 when xcodebuild fails, when any test fails, and when zero tests executed;
#   - the failed test names are printed, with the first error of each.
# Run it through `node tools/gloop/check.mjs --gate ios-ui-phone`, which adds the watchdog and the locks.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: ui-test.sh <phone|tablet> [-only <Class>[/<test>]]" >&2; exit 2; }
device="${1:-}"; only=""
case "${device}" in phone|tablet) shift ;; *) usage ;; esac
while [ $# -gt 0 ]; do
  case "${1}" in
    -only) [ $# -ge 2 ] || usage; only="${2}"; shift 2 ;;
    *) usage ;;
  esac
done

sy_disk_check
log_dir="${SY_ROOT}/.gloop/logs"; mkdir -p "${log_dir}"
log="${log_dir}/ios-ui-${device}.log"
label="ios-ui ${device}"

cd "${SY_IOS_DIR}" || exit 1
if ! xcodegen generate --quiet >"${log}" 2>&1; then
  echo "${label}: xcodegen failed"; tail -5 "${log}"; exit 1
fi

udid="$(bash "${SY_IOS_DIR}/scripts/sim.sh" "${device}" boot)" || exit 1
[ -n "${udid}" ] || { echo "${label}: no simulator"; exit 1; }

# Fixture server (fixture piece). Each runner uses its own port: FIXTURE_PORT, else fixturePortIos.
fixture="${SY_ROOT}/tools/gloop/fixture-server.mjs"
fixture_started=0
[ -f "${fixture}" ] || { echo "${label}: ${fixture} is missing; install the fixture piece"; exit 1; }
fixture_port="${FIXTURE_PORT:-$(sy_local fixturePortIos)}"
[ -n "${fixture_port}" ] || { echo "${label}: fixturePortIos is not set in gloop.local.json (node tools/gloop/doctor.mjs --allocate), and FIXTURE_PORT is not set"; exit 1; }
out="$(node "${fixture}" start --port "${fixture_port}" 2>&1)" || { echo "${label}: fixture server did not start: ${out}"; exit 1; }
case "${out}" in started*) fixture_started=1 ;; esac
# xcodebuild hands TEST_RUNNER_<NAME> to the test process as <NAME>.
export TEST_RUNNER_FIXTURE_BASE="http://127.0.0.1:${fixture_port}"
cleanup() {
  if [ "${fixture_started}" -eq 1 ]; then node "${fixture}" stop --port "${fixture_port}" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

set -- xcodebuild test -project App.xcodeproj -scheme App \
  -destination "platform=iOS Simulator,id=${udid}" \
  -derivedDataPath "$(sy_derived_data)" -parallel-testing-enabled NO
if [ -n "${only}" ]; then set -- "$@" "-only-testing:AppUITests/${only}"; fi

echo "${label}: simulator ${udid}, log ${log}"
"$@" >>"${log}" 2>&1
rc=$?
node "${SY_IOS_DIR}/scripts/xc-result.mjs" "${log}" --label "${label}" --min 1
result=$?
if [ "${rc}" -ne 0 ] && [ "${result}" -eq 0 ]; then
  echo "${label}: xcodebuild exited ${rc} although no test failed; last lines of the log:"; tail -5 "${log}"
fi
[ "${rc}" -eq 0 ] && [ "${result}" -eq 0 ]
