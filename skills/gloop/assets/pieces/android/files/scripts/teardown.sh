# gloop-engine android@0.1.0 — do not edit here; fix it in the gloop skill
# Removes what this project put on the machine for Android, and nothing else.
#   bash apps/android/scripts/teardown.sh devices   stop and delete this project's two AVDs (names from gloop.local.json)
#   bash apps/android/scripts/teardown.sh build     delete build output inside apps/android (build/, .gradle/, .kotlin/)
#   bash apps/android/scripts/teardown.sh all       both
# Never touched: other projects' AVDs, the shared ~/.gradle cache, the Gradle daemon, system images.
# The scripts create the devices again on the next run (emu.sh create, then the UI gate).
set -uo pipefail
. "$(dirname "$0")/lib.sh"
[ $# -eq 1 ] || { echo "usage: teardown.sh <devices|build|all>" >&2; exit 2; }
case "${1}" in devices|build|all) ;; *) echo "usage: teardown.sh <devices|build|all>" >&2; exit 2 ;; esac
rc=0
if [ "${1}" = "devices" ] || [ "${1}" = "all" ]; then
  for device in phone tablet; do
    bash "${SY_ANDROID_DIR}/scripts/emu.sh" delete "${device}" || rc=1
  done
fi
if [ "${1}" = "build" ] || [ "${1}" = "all" ]; then
  for dir in "${SY_ANDROID_DIR}/build" "${SY_ANDROID_DIR}"/*/build "${SY_ANDROID_DIR}/.gradle" "${SY_ANDROID_DIR}/.kotlin"; do
    if [ -d "${dir}" ]; then rm -rf "${dir}" && echo "removed ${dir#"${SY_ROOT}/"}"; fi
  done
fi
exit "${rc}"
