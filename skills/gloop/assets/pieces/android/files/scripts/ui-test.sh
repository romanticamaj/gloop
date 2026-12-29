# gloop-engine android@0.1.0 — do not edit here; fix it in the gloop skill
# Instrumented UI tests on the project's own emulator.
#   bash apps/android/scripts/ui-test.sh phone
#   bash apps/android/scripts/ui-test.sh tablet -only HomeTest
#   bash apps/android/scripts/ui-test.sh phone -only HomeTest#showsInjectedToday
#
# Always: Gradle builds two APKs -> `adb -s <serial> install` (with a time limit) -> `adb -s <serial> shell
# am instrument`. Never installDebug or connectedAndroidTest: those install on every attached device, the
# owner's phone included, and hang on another session's emulator.
# Exit 1 when the build fails, a test fails, the process crashes, or zero tests executed. Exit 75 when
# another instrumented run is using the emulator.
# Run it through `node tools/gloop/check.mjs --gate android-ui-phone`, which adds the watchdog and the locks.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: ui-test.sh <phone|tablet> [-only <Class>[#<test>]]" >&2; exit 2; }
device="${1:-}"; only=""
case "${device}" in phone|tablet) shift ;; *) usage ;; esac
while [ $# -gt 0 ]; do
  case "${1}" in
    -only) [ $# -ge 2 ] || usage; only="${2}"; shift 2 ;;
    *) usage ;;
  esac
done

sy_disk_check
export ANDROID_HOME="$(sy_sdk)"
label="android-ui ${device}"
log_dir="${SY_ROOT}/.gloop/logs"; mkdir -p "${log_dir}"
log="${log_dir}/android-ui-${device}.log"
package="$(sy_package)"
[ -n "${package}" ] || { echo "${label}: applicationId not found in app/build.gradle.kts"; exit 1; }

cd "${SY_ANDROID_DIR}" || exit 1
./gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest >"${log}" 2>&1
rc=$?
if [ "${rc}" -ne 0 ]; then echo "${label}: build failed (gradle exited ${rc}); last lines of ${log}:"; tail -15 "${log}"; exit 1; fi
app_apk="app/build/outputs/apk/debug/app-debug.apk"
test_apk="app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk"
[ -f "${app_apk}" ] && [ -f "${test_apk}" ] || { echo "${label}: APKs not found after the build"; exit 1; }

serial="$(bash "${SY_ANDROID_DIR}/scripts/emu.sh" boot "${device}")" || { echo "${label}: emulator not available"; exit 1; }
if bash "${SY_ANDROID_DIR}/scripts/instrument-busy.sh" "${serial}"; then
  echo "${label}: another instrumented run is using ${serial}"; exit 75
fi
bash "${SY_ANDROID_DIR}/scripts/emu.sh" check-fg "${device}" >>"${log}" || exit 3
sy_adb_install "${serial}" "${app_apk}" "${log}" || { echo "${label}: could not install the app APK (see ${log})"; exit 1; }
sy_adb_install "${serial}" "${test_apk}" "${log}" || { echo "${label}: could not install the test APK (see ${log})"; exit 1; }

# Fixture server (fixture piece). Each runner uses its own port: FIXTURE_PORT, else fixturePortAndroid.
# 10.0.2.2 is the emulator's name for the host's loopback.
fixture="${SY_ROOT}/tools/gloop/fixture-server.mjs"
fixture_started=0
[ -f "${fixture}" ] || { echo "${label}: ${fixture} is missing; install the fixture piece"; exit 1; }
fixture_port="${FIXTURE_PORT:-$(sy_local fixturePortAndroid)}"
[ -n "${fixture_port}" ] || { echo "${label}: fixturePortAndroid is not set in gloop.local.json (node tools/gloop/doctor.mjs --allocate), and FIXTURE_PORT is not set"; exit 1; }
out="$(node "${fixture}" start --port "${fixture_port}" 2>&1)" || { echo "${label}: fixture server did not start: ${out}"; exit 1; }
case "${out}" in started*) fixture_started=1 ;; esac
cleanup() {
  if [ "${fixture_started}" -eq 1 ]; then node "${fixture}" stop --port "${fixture_port}" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

set -- shell am instrument -w -r
if [ -n "${only}" ]; then
  case "${only}" in *.*) class="${only}" ;; *) class="${package}.${only}" ;; esac
  set -- "$@" -e class "${class}"
fi
set -- "$@" -e fixtureBase "http://10.0.2.2:${fixture_port}"
set -- "$@" "${package}.test/androidx.test.runner.AndroidJUnitRunner"

echo "${label}: ${serial}, log ${log}"
result_log="${log_dir}/android-ui-${device}.instrument.log"
sy_adb -s "${serial}" "$@" >"${result_log}" 2>&1
rc=$?
node "${SY_ANDROID_DIR}/scripts/am-result.mjs" "${result_log}" --label "${label}" --min 1
result=$?
[ "${rc}" -eq 0 ] && [ "${result}" -eq 0 ]
