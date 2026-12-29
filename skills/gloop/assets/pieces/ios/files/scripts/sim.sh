# gloop-engine ios@0.1.0 — do not edit here; fix it in the gloop skill
# The project's own simulators. Never the Xcode default devices: other sessions on the same Mac boot them,
# change their appearance and take the foreground, which makes UI tests fail at random.
#
#   bash apps/ios/scripts/sim.sh phone            create if missing, boot if needed, print the UDID
#   bash apps/ios/scripts/sim.sh tablet udid      print the UDID, exit 1 when the device does not exist
#   bash apps/ios/scripts/sim.sh tablet shutdown  shut down this one device
#   bash apps/ios/scripts/sim.sh phone delete     delete this one device
#   bash apps/ios/scripts/sim.sh phone launch [-<PREFIX>_<NAME> <value> …]   start the installed debug app with test hooks
#   bash apps/ios/scripts/sim.sh tablet screenshot <file.png>               save what the simulator shows now
#
# Names come from gloop.local.json: iosSimPhone, iosSimTablet (`doctor.mjs --allocate` picks names no other
# project uses). Optional: iosSimPhoneType, iosSimTabletType (a name from `xcrun simctl list devicetypes`;
# default: the newest "iPhone <n> Pro" and the newest "iPad Pro 11-inch"), iosSimRuntime (default: the newest
# iOS runtime installed). The script only ever touches a device whose name equals the configured name.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: sim.sh <phone|tablet> [boot|udid|shutdown|delete]   |   sim.sh <phone|tablet> launch [app arguments …]   |   sim.sh <phone|tablet> screenshot <file.png>" >&2; exit 2; }
device="${1:-}"; action="${2:-boot}"
case "${action}" in
  launch) shift 2 ;;
  screenshot) [ $# -eq 3 ] || usage; shift 2 ;;
  *) [ $# -le 2 ] || usage ;;
esac
case "${device}" in
  phone) name_key=iosSimPhone; type_key=iosSimPhoneType; type_pattern='^iPhone [0-9]+ Pro$' ;;
  tablet) name_key=iosSimTablet; type_key=iosSimTabletType; type_pattern='^iPad Pro 11-inch' ;;
  *) usage ;;
esac
case "${action}" in boot|udid|shutdown|delete|launch|screenshot) ;; *) usage ;; esac

name="$(sy_local "${name_key}")"
[ -n "${name}" ] || sy_die "${name_key} is not set in gloop.local.json. Run: node tools/gloop/doctor.mjs --allocate (or give this project its own simulator name)." 2

# Prints "<udid> <state>" of the first available device with exactly this name.
lookup() {
  xcrun simctl list devices -j | node -e '
    const name = process.argv[1];
    let text = "";
    process.stdin.on("data", (c) => (text += c)).on("end", () => {
      const all = Object.values(JSON.parse(text).devices).flat().filter((d) => d.name === name && d.isAvailable !== false);
      if (all.length > 1) console.error(`warning: ${all.length} simulators are named "${name}"; using the first`);
      if (all.length) console.log(`${all[0].udid} ${all[0].state}`);
    });
  ' "${name}"
}
# Newest entry of a simctl JSON list ("runtimes" or "devicetypes") whose name matches a pattern.
newest() {
  xcrun simctl list "${1}" -j | node -e '
    const [list, pattern] = process.argv.slice(1);
    let text = "";
    process.stdin.on("data", (c) => (text += c)).on("end", () => {
      const key = (v) => String(v || "0").split(".").map((n) => String(n).padStart(6, "0")).join(".");
      const rows = JSON.parse(text)[list].filter((r) => r.isAvailable !== false && new RegExp(pattern).test(r.name));
      rows.sort((a, b) => {
        const x = key(a.version || a.minRuntimeVersionString), y = key(b.version || b.minRuntimeVersionString);
        return x === y ? 0 : x < y ? 1 : -1;
      });
      if (rows.length) console.log(rows[0].identifier);
    });
  ' "${1}" "${2}"
}
found="$(lookup)"
udid="${found%% *}"; state="${found#* }"

case "${action}" in
  udid)
    [ -n "${udid}" ] || sy_die "simulator \"${name}\" does not exist; run: sim.sh ${device}"
    echo "${udid}" ;;
  shutdown)
    if [ -n "${udid}" ] && [ "${state}" = "Booted" ]; then xcrun simctl shutdown "${udid}"; fi ;;
  delete)
    if [ -n "${udid}" ]; then xcrun simctl delete "${udid}"; echo "deleted simulator \"${name}\""; else echo "simulator \"${name}\" does not exist"; fi ;;
  launch)
    # Looking at the app by hand: the debug build that the last UI run installed, with the hooks the tests use.
    [ -n "${udid}" ] && [ "${state}" = "Booted" ] || sy_die "simulator \"${name}\" is not booted; run: sim.sh ${device}"
    bundle="$(sed -n 's/^[[:space:]]*PRODUCT_BUNDLE_IDENTIFIER:[[:space:]]*"\{0,1\}\([^"[:space:]]*\)"\{0,1\}[[:space:]]*$/\1/p' "${SY_IOS_DIR}/project.yml" | grep -v '\.uitests$' | head -1)"
    [ -n "${bundle}" ] || sy_die "PRODUCT_BUNDLE_IDENTIFIER not found in apps/ios/project.yml"
    xcrun simctl launch --terminate-running-process "${udid}" "${bundle}" "$@" >/dev/null || sy_die "could not start ${bundle} on \"${name}\" (is the debug build installed? run the UI gate once)"
    echo "launched ${bundle} on ${udid}" ;;
  screenshot)
    [ -n "${udid}" ] && [ "${state}" = "Booted" ] || sy_die "simulator \"${name}\" is not booted; run: sim.sh ${device}"
    mkdir -p "$(dirname "${1}")"
    xcrun simctl io "${udid}" screenshot "${1}" >/dev/null 2>&1 || sy_die "simctl could not take a screenshot of \"${name}\""
    echo "${1}" ;;
  boot)
    if [ -z "${udid}" ]; then
      type="$(sy_local "${type_key}")"
      [ -n "${type}" ] || type="$(newest devicetypes "${type_pattern}")"
      [ -n "${type}" ] || sy_die "no simulator device type found for ${device}; set ${type_key} in gloop.local.json (see: xcrun simctl list devicetypes)."
      runtime="$(sy_local iosSimRuntime)"
      [ -n "${runtime}" ] || runtime="$(newest runtimes '^iOS ')"
      [ -n "${runtime}" ] || sy_die "no iOS simulator runtime is installed (Xcode > Settings > Components)."
      udid="$(xcrun simctl create "${name}" "${type}" "${runtime}")"
      state="Shutdown"
      echo "created simulator \"${name}\" (${type}, ${runtime})" >&2
    fi
    if [ "${state}" != "Booted" ]; then
      xcrun simctl boot "${udid}" >/dev/null
      xcrun simctl bootstatus "${udid}" -b >/dev/null
    fi
    echo "${udid}" ;;
esac
