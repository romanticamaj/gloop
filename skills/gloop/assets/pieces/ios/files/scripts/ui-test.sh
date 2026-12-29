# gloop-engine ios@0.2.0 — do not edit here; fix it in the gloop skill
# UI tests on the project's own simulator, or on the real iPhone or iPad attached to this Mac.
#   bash apps/ios/scripts/ui-test.sh phone
#   bash apps/ios/scripts/ui-test.sh tablet -only HomeUITests
#   bash apps/ios/scripts/ui-test.sh phone -only HomeUITests/testShowsInjectedToday
#   bash apps/ios/scripts/ui-test.sh device              the attached device (scripts/device.sh says which)
#
# On a real device:
#   - the build is signed for the team in gloop.local.json (appleTeamId) with automatic signing; Xcode registers
#     the test build's bundle id and the device with that team the first time;
#   - the test build has its own bundle id (the app's id + ".dev"), so it sits beside the app the owner uses
#     and the tests' reset never touches that app's data. It refuses to run when project.yml has no place for
#     the suffix, unless the owner set iosDeviceReplaceApp in gloop.local.json;
#   - the fixture server listens on this Mac's network address for the length of the run, because a device
#     cannot reach 127.0.0.1 of the Mac; both must be on the same network;
#   - the device has to be unlocked, with Developer Mode on.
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

usage() { echo "usage: ui-test.sh <phone|tablet|device> [-only <Class>[/<test>]]" >&2; exit 2; }
device="${1:-}"; only=""
case "${device}" in phone|tablet|device) shift ;; *) usage ;; esac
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

# A real device: settle everything that can be settled before the long build.
fixture_host="127.0.0.1"; fixture_bind="127.0.0.1"
team=""; suffix=""
if [ "${device}" = "device" ]; then
  udid="$(bash "${SY_IOS_DIR}/scripts/device.sh" pick 2>"${log}.pick")" || { echo "${label}: $(cat "${log}.pick")"; rm -f "${log}.pick"; exit 1; }
  rm -f "${log}.pick"
  team="$(sy_local appleTeamId)"
  [ -n "${team}" ] || { echo "${label}: appleTeamId is not set in gloop.local.json. A build for a real device is signed for an Apple team (owner step ios-team-id)."; exit 1; }
  bundle="$(sy_bundle)"
  case "${bundle}" in
    "") echo "${label}: PRODUCT_BUNDLE_IDENTIFIER not found in apps/ios/project.yml"; exit 1 ;;
    com.example.*) echo "${label}: the bundle id is still the placeholder ${bundle}. Signing for a device registers the id with the Apple team, so choose the real one first (owner step ios-bundle-id)."; exit 1 ;;
  esac
  suffix="$(sy_device_suffix)"
  if [ -n "${suffix}" ] && ! grep -q 'PRODUCT_BUNDLE_IDENTIFIER:.*\$(GLOOP_ID_SUFFIX)' project.yml; then
    echo "${label}: apps/ios/project.yml has no place for the test build's own bundle id, so this run would install over the app that is on the device and the tests would reset its data. Nothing was built or installed."
    echo "  Either give the test build its own id: in project.yml write the App target's id as"
    echo "      PRODUCT_BUNDLE_IDENTIFIER: ${bundle}\$(GLOOP_ID_SUFFIX)"
    echo "    and add  GLOOP_ID_SUFFIX: \"\"  to the top-level settings.base;"
    echo "  or, if the owner agrees that the app on the device is replaced and its data reset, set iosDeviceReplaceApp to true in gloop.local.json."
    exit 1
  fi
  fixture_host="${GLOOP_DEVICE_HOST:-$(sy_local iosDeviceHost)}"
  if [ -z "${fixture_host}" ]; then
    interface="$(route -n get default 2>/dev/null | awk '/interface:/ { print $2 }')"
    [ -n "${interface}" ] && fixture_host="$(ipconfig getifaddr "${interface}" 2>/dev/null || true)"
  fi
  [ -n "${fixture_host}" ] || { echo "${label}: cannot tell this Mac's address on the local network (the device reaches the fixture server there). Set iosDeviceHost in gloop.local.json."; exit 1; }
  fixture_bind="0.0.0.0"
fi

if ! xcodegen generate --quiet >"${log}" 2>&1; then
  echo "${label}: xcodegen failed"; tail -5 "${log}"; exit 1
fi

if [ "${device}" != "device" ]; then
  udid="$(bash "${SY_IOS_DIR}/scripts/sim.sh" "${device}" boot)" || exit 1
  [ -n "${udid}" ] || { echo "${label}: no simulator"; exit 1; }
fi

# Fixture server (fixture piece). Each runner uses its own port: FIXTURE_PORT, else fixturePortIos.
fixture="${SY_ROOT}/tools/gloop/fixture-server.mjs"
fixture_started=0
[ -f "${fixture}" ] || { echo "${label}: ${fixture} is missing; install the fixture piece"; exit 1; }
fixture_port="${FIXTURE_PORT:-$(sy_local fixturePortIos)}"
[ -n "${fixture_port}" ] || { echo "${label}: fixturePortIos is not set in gloop.local.json (node tools/gloop/doctor.mjs --allocate), and FIXTURE_PORT is not set"; exit 1; }
out="$(node "${fixture}" start --port "${fixture_port}" --host "${fixture_bind}" 2>&1)" || { echo "${label}: fixture server did not start: ${out}"; exit 1; }
case "${out}" in started*) fixture_started=1 ;; esac
cleanup() {
  if [ "${fixture_started}" -eq 1 ]; then node "${fixture}" stop --port "${fixture_port}" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
# A server that was already running may listen on 127.0.0.1 only, where a device cannot reach it.
# (Any answer will do: the control paths answer loopback only, and `start` has checked whose server this is.)
if [ "${device}" = "device" ] && ! node -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(3000) }).then(() => process.exit(0), () => process.exit(1))' "http://${fixture_host}:${fixture_port}/"; then
  echo "${label}: the fixture server on port ${fixture_port} does not answer at ${fixture_host}, the address the device would use. If one was already running for the simulators, stop it (node tools/gloop/fixture-server.mjs stop --port ${fixture_port}) and run this again; if the address is wrong, set iosDeviceHost in gloop.local.json."
  exit 1
fi
# xcodebuild hands TEST_RUNNER_<NAME> to the test process as <NAME>.
export TEST_RUNNER_FIXTURE_BASE="http://${fixture_host}:${fixture_port}"

if [ "${device}" = "device" ]; then
  set -- xcodebuild test -project App.xcodeproj -scheme App \
    -destination "platform=iOS,id=${udid}" \
    -derivedDataPath "$(sy_derived_data)" -parallel-testing-enabled NO \
    -allowProvisioningUpdates "DEVELOPMENT_TEAM=${team}" "GLOOP_ID_SUFFIX=${suffix}"
else
  set -- xcodebuild test -project App.xcodeproj -scheme App \
    -destination "platform=iOS Simulator,id=${udid}" \
    -derivedDataPath "$(sy_derived_data)" -parallel-testing-enabled NO
fi
if [ -n "${only}" ]; then set -- "$@" "-only-testing:AppUITests/${only}"; fi

if [ "${device}" = "device" ]; then echo "${label}: device ${udid}, app id ${bundle}${suffix}, fixtures at ${fixture_host}:${fixture_port}, log ${log}"
else echo "${label}: simulator ${udid}, log ${log}"; fi
"$@" >>"${log}" 2>&1
rc=$?
node "${SY_IOS_DIR}/scripts/xc-result.mjs" "${log}" --label "${label}" --min 1
result=$?
if [ "${rc}" -ne 0 ] && [ "${result}" -eq 0 ]; then
  echo "${label}: xcodebuild exited ${rc} although no test failed; last lines of the log:"; tail -5 "${log}"
fi
if [ "${device}" = "device" ] && [ "${rc}" -ne 0 ]; then
  # The usual reasons a device run stops before any test, each with what the owner does about it.
  hint() { if grep -Eqi "${1}" "${log}"; then echo "${label}: ${2}"; fi; }
  hint 'device is locked|unlock .* to continue|passcode protected' "the device was locked. Unlock it and keep it awake during the run."
  hint 'developer mode' "Developer Mode is off on the device (Settings > Privacy & Security > Developer Mode)."
  hint 'no account for team|no profiles for|requires a provisioning profile|no signing certificate' "Xcode could not sign for team ${team}. Sign in to an Apple ID of that team in Xcode > Settings > Accounts on this Mac (owner step ios-device)."
  hint 'not been explicitly trusted|untrusted developer|invalid code signature' "the device does not trust this developer yet: on the device, Settings > General > VPN & Device Management, trust the developer app."
  hint 'timed out waiting for all destinations|is not connected|device is busy|preparing .* for development' "Xcode could not reach the device or is still preparing it. Check the cable, wait until Xcode's Devices window shows it ready, and run this again."
fi
[ "${rc}" -eq 0 ] && [ "${result}" -eq 0 ]
