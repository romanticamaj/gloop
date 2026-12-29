# gloop-engine ios@0.1.0 — do not edit here; fix it in the gloop skill
# Unit tests of the pure Swift packages, on the Mac, no simulator.
#   bash apps/ios/scripts/unit.sh
# Runs `swift test` for every package under apps/ios/Packages. Red when a package fails, and red when a
# package ran zero tests ("it compiled" is not "it was tested").
set -uo pipefail
. "$(dirname "$0")/lib.sh"
[ $# -eq 0 ] || { echo "usage: unit.sh" >&2; exit 2; }

log_dir="${SY_ROOT}/.gloop/logs"; mkdir -p "${log_dir}"
red=0; found=0
for manifest in "${SY_IOS_DIR}"/Packages/*/Package.swift; do
  [ -f "${manifest}" ] || continue
  found=1
  pkg="$(dirname "${manifest}")"; name="$(basename "${pkg}")"
  log="${log_dir}/ios-unit-${name}.log"
  swift test --package-path "${pkg}" >"${log}" 2>&1
  rc=$?
  node "${SY_IOS_DIR}/scripts/xc-result.mjs" "${log}" --label "ios-unit ${name}" --min 1 || red=1
  if [ "${rc}" -ne 0 ]; then echo "ios-unit ${name}: swift test exited ${rc} (log: ${log})"; red=1; fi
done
[ "${found}" -eq 1 ] || { echo "ios-unit: no Swift package under apps/ios/Packages"; exit 1; }
exit "${red}"
