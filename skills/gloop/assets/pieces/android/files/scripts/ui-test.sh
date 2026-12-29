# gloop-engine android@0.2.0 — do not edit here; fix it in the gloop skill
# Instrumented UI tests on the project's own emulator, or on the real phone or tablet attached to this machine.
#   bash apps/android/scripts/ui-test.sh phone
#   bash apps/android/scripts/ui-test.sh tablet -only HomeTest
#   bash apps/android/scripts/ui-test.sh phone -only HomeTest#showsInjectedToday
#   bash apps/android/scripts/ui-test.sh device           the attached real device (scripts/device.sh says which)
#
# On a real device:
#   - the test build has its own application id (the app's id + ".dev"), so it sits beside the app the owner
#     uses and the tests' reset never touches that app's data. It refuses to run when the Gradle file has no
#     place for the suffix, unless the owner set androidDeviceReplaceApp in gloop.local.json;
#   - nothing is ever uninstalled to make room: an app of the same id from another source stops the run;
#   - the fixture server is reached through `adb reverse` on the cable, so no shared network is needed;
#   - the device has to be unlocked and awake, with the USB debugging prompt accepted.
#
# Always: Gradle builds two APKs -> `adb -s <serial> install` (with a time limit) -> `adb -s <serial> shell
# am instrument`. Never installDebug or connectedAndroidTest: those install on every attached device, the
# owner's phone included, and hang on another session's emulator.
# Exit 1 when the build fails, a test fails, the process crashes, or zero tests executed. Exit 75 when
# another instrumented run is using the emulator.
# Run it through `node tools/gloop/check.mjs --gate android-ui-phone`, which adds the watchdog and the locks.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: ui-test.sh <phone|tablet|device> [-only <Class>[#<test>]]" >&2; exit 2; }
device="${1:-}"; only=""
case "${device}" in phone|tablet|device) shift ;; *) usage ;; esac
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

# A real device: settle everything that can be settled before the build.
suffix=""; serial=""
if [ "${device}" = "device" ]; then
  serial="$(bash "${SY_ANDROID_DIR}/scripts/device.sh" pick 2>"${log}.pick")" || { echo "${label}: $(cat "${log}.pick")"; rm -f "${log}.pick"; exit 1; }
  rm -f "${log}.pick"
  suffix="$(sy_device_suffix)"
  if [ -n "${suffix}" ] && ! grep -q 'gloopIdSuffix' app/build.gradle.kts; then
    echo "${label}: apps/android/app/build.gradle.kts has no place for the test build's own application id, so this run would install over the app that is on the device and the tests would reset its data. Nothing was built or installed."
    echo "  Either give the test build its own id: in the debug build type add"
    echo "      (project.findProperty(\"gloopIdSuffix\") as String?)?.takeIf { it.isNotEmpty() }?.let { applicationIdSuffix = it }"
    echo "  or, if the owner agrees that the app on the device is replaced and its data reset, set androidDeviceReplaceApp to true in gloop.local.json."
    exit 1
  fi
fi

if [ -n "${suffix}" ]; then ./gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest "-PgloopIdSuffix=${suffix}" >"${log}" 2>&1
else ./gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest >"${log}" 2>&1; fi
rc=$?
if [ "${rc}" -ne 0 ]; then echo "${label}: build failed (gradle exited ${rc}); last lines of ${log}:"; tail -15 "${log}"; exit 1; fi
app_apk="app/build/outputs/apk/debug/app-debug.apk"
test_apk="app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk"
[ -f "${app_apk}" ] && [ -f "${test_apk}" ] || { echo "${label}: APKs not found after the build"; exit 1; }

if [ "${device}" != "device" ]; then
  serial="$(bash "${SY_ANDROID_DIR}/scripts/emu.sh" boot "${device}")" || { echo "${label}: emulator not available"; exit 1; }
fi
if bash "${SY_ANDROID_DIR}/scripts/instrument-busy.sh" "${serial}"; then
  echo "${label}: another instrumented run is using ${serial}"; exit 75
fi
if [ "${device}" = "device" ]; then
  # Wake the screen. Unlocking is the owner's: a locked device shows in the failure below.
  sy_timeout 10 sy_adb -s "${serial}" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
else
  bash "${SY_ANDROID_DIR}/scripts/emu.sh" check-fg "${device}" >>"${log}" || exit 3
fi
install_failed() {
  echo "${label}: could not install the ${1} APK (see ${log})"
  if [ "${device}" = "device" ]; then
    if grep -q 'INSTALL_FAILED_UPDATE_INCOMPATIBLE\|INSTALL_FAILED_VERSION_DOWNGRADE' "${log}"; then
      echo "${label}: the device already has an app with this id from another source or a newer version. Nothing was removed; removing it would delete its data, which is the owner's call."
    fi
    if grep -q 'INSTALL_FAILED_USER_RESTRICTED\|INSTALL_CANCELED_BY_USER' "${log}"; then
      echo "${label}: the device refused the install. Allow installing over USB in its developer options, and accept the prompt on its screen."
    fi
  fi
  exit 1
}
sy_adb_install "${serial}" "${app_apk}" "${log}" || install_failed app
sy_adb_install "${serial}" "${test_apk}" "${log}" || install_failed test

# Fixture server (fixture piece). Each runner uses its own port: FIXTURE_PORT, else fixturePortAndroid.
# 10.0.2.2 is the emulator's name for the host's loopback. A real device has no such name: `adb reverse`
# makes the device's own 127.0.0.1:<port> lead to this machine's, over the cable.
fixture="${SY_ROOT}/tools/gloop/fixture-server.mjs"
fixture_started=0
[ -f "${fixture}" ] || { echo "${label}: ${fixture} is missing; install the fixture piece"; exit 1; }
fixture_port="${FIXTURE_PORT:-$(sy_local fixturePortAndroid)}"
[ -n "${fixture_port}" ] || { echo "${label}: fixturePortAndroid is not set in gloop.local.json (node tools/gloop/doctor.mjs --allocate), and FIXTURE_PORT is not set"; exit 1; }
out="$(node "${fixture}" start --port "${fixture_port}" 2>&1)" || { echo "${label}: fixture server did not start: ${out}"; exit 1; }
case "${out}" in started*) fixture_started=1 ;; esac
reversed=0
cleanup() {
  if [ "${reversed}" -eq 1 ]; then sy_timeout 10 sy_adb -s "${serial}" reverse --remove "tcp:${fixture_port}" >/dev/null 2>&1 || true; fi
  if [ "${fixture_started}" -eq 1 ]; then node "${fixture}" stop --port "${fixture_port}" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
fixture_host="10.0.2.2"
if [ "${device}" = "device" ]; then
  sy_timeout 20 sy_adb -s "${serial}" reverse "tcp:${fixture_port}" "tcp:${fixture_port}" >>"${log}" 2>&1 || { echo "${label}: adb reverse failed, so the device cannot reach the fixture server (see ${log})"; exit 1; }
  reversed=1
  fixture_host="127.0.0.1"
fi

set -- shell am instrument -w -r
if [ -n "${only}" ]; then
  case "${only}" in *.*) class="${only}" ;; *) class="${package}.${only}" ;; esac
  set -- "$@" -e class "${class}"
fi
set -- "$@" -e fixtureBase "http://${fixture_host}:${fixture_port}"
set -- "$@" "${package}${suffix}.test/androidx.test.runner.AndroidJUnitRunner"

echo "${label}: ${serial}, log ${log}"
result_log="${log_dir}/android-ui-${device}.instrument.log"
sy_adb -s "${serial}" "$@" >"${result_log}" 2>&1
rc=$?
node "${SY_ANDROID_DIR}/scripts/am-result.mjs" "${result_log}" --label "${label}" --min 1
result=$?
if [ "${device}" = "device" ] && { [ "${rc}" -ne 0 ] || [ "${result}" -ne 0 ]; }; then
  echo "${label}: on a real device, check first that it was unlocked and awake for the whole run and that no system dialog was in front."
fi
[ "${rc}" -eq 0 ] && [ "${result}" -eq 0 ]
