# gloop-engine ios@0.1.0 — do not edit here; fix it in the gloop skill
# Removes what this project put on the machine for iOS, and nothing else.
#   bash apps/ios/scripts/teardown.sh devices   delete this project's two simulators (names from gloop.local.json)
#   bash apps/ios/scripts/teardown.sh build     delete the project's shared DerivedData, the generated .xcodeproj and
#                                               the Swift package build directories
#   bash apps/ios/scripts/teardown.sh all       both
# Never touched: other simulators, other DerivedData directories, Xcode's module caches.
# The scripts create everything again on the next run.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
[ $# -eq 1 ] || { echo "usage: teardown.sh <devices|build|all>" >&2; exit 2; }
case "${1}" in devices|build|all) ;; *) echo "usage: teardown.sh <devices|build|all>" >&2; exit 2 ;; esac
rc=0
if [ "${1}" = "devices" ] || [ "${1}" = "all" ]; then
  for device in phone tablet; do
    bash "${SY_IOS_DIR}/scripts/sim.sh" "${device}" delete || rc=1
  done
fi
if [ "${1}" = "build" ] || [ "${1}" = "all" ]; then
  derived="$(sy_derived_data)"
  # Only a directory that is clearly this project's own build output: several levels deep, not a home or a root.
  case "${derived}" in
    */DerivedData/?*|"${SY_ROOT}"/?*)
      if [ -d "${derived}" ]; then rm -rf "${derived}" && echo "removed ${derived/#${HOME}/~}"; fi ;;
    *) echo "left alone: ${derived/#${HOME}/~} (not under a DerivedData directory or the project; remove it yourself)" >&2; rc=1 ;;
  esac
  for dir in "${SY_IOS_DIR}"/*.xcodeproj "${SY_IOS_DIR}"/Packages/*/.build "${SY_IOS_DIR}/DerivedData"; do
    if [ -d "${dir}" ]; then rm -rf "${dir}" && echo "removed ${dir#"${SY_ROOT}/"}"; fi
  done
fi
exit "${rc}"
