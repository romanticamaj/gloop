# gloop-engine android@0.2.0 — do not edit here; fix it in the gloop skill
# JVM unit tests (no emulator; runs on macOS and Linux).
#   bash apps/android/scripts/unit.sh
# Runs :domain:test and :app:testDebugUnitTest. Red when Gradle fails, when a test fails, and when zero
# tests ran. Does not stop the Gradle daemon (other work on the machine shares it).
set -uo pipefail
. "$(dirname "$0")/lib.sh"
[ $# -eq 0 ] || { echo "usage: unit.sh" >&2; exit 2; }

export ANDROID_HOME="$(sy_sdk)"
log_dir="${SY_ROOT}/.gloop/logs"; mkdir -p "${log_dir}"
log="${log_dir}/android-unit.log"
cd "${SY_ANDROID_DIR}" || exit 1
# Old result files would be counted as this run's tests.
rm -rf domain/build/test-results app/build/test-results
./gradlew -q :domain:test :app:testDebugUnitTest >"${log}" 2>&1
rc=$?
node "${SY_ANDROID_DIR}/scripts/junit-result.mjs" --label "android-unit" --min 1 domain/build/test-results app/build/test-results
result=$?
if [ "${rc}" -ne 0 ]; then echo "android-unit: gradle exited ${rc}; last lines of ${log}:"; tail -15 "${log}"; fi
[ "${rc}" -eq 0 ] && [ "${result}" -eq 0 ]
