# gloop-engine ios@0.2.0 — do not edit here; fix it in the gloop skill
# The real iPhone or iPad on this Mac (on a cable, or paired and reachable over the network).
#
#   bash apps/ios/scripts/device.sh list     every attached device: udid, name, model, iOS, Developer Mode
#   bash apps/ios/scripts/device.sh pick     print the UDID of the device the UI tests use
#   bash apps/ios/scripts/device.sh probe    for gates.json `when`: exit 0 there is a device to test on · exit 1 there is none
#   bash apps/ios/scripts/device.sh clean    remove the test build and the test runner from the device
#
# Which device: `iosDevice` in gloop.local.json. Not set or "off": none, real-device tests are off on this
# machine (a run puts a build on a personal device, so the owner switches it on). "auto": the one attached
# device; several attached is an error, never a guess. Otherwise a UDID or the device's exact name.
# Exit of pick: 0 found · 1 nothing to test on (not switched on, none attached, the named one is away, locked)
#               · 2 something the owner has to settle (several devices, Developer Mode off).
# It only lists and asks; `clean` is the one action that changes the device, and it removes nothing but the
# two apps the UI gate installed.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: device.sh list|pick|probe|clean" >&2; exit 2; }
[ $# -eq 1 ] || usage
action="${1}"
case "${action}" in list|pick|probe|clean) ;; *) usage ;; esac

# One line per attached physical device: udid <TAB> name <TAB> model <TAB> iOS <TAB> developer mode
attached() {
  local out
  out="$(mktemp "${TMPDIR:-/tmp}/gloop-devices.XXXXXX")" || return 1
  if ! xcrun devicectl list devices --json-output "${out}" >/dev/null 2>&1; then rm -f "${out}"; return 1; fi
  node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch { process.exit(1); }
    for (const d of (doc.result && doc.result.devices) || []) {
      const hw = d.hardwareProperties || {}, dev = d.deviceProperties || {}, con = d.connectionProperties || {};
      if (hw.reality !== "physical" || hw.platform !== "iOS" || !hw.udid) continue;
      // A device this Mac has seen before stays in the list; "unavailable" is one that is not here now.
      if (con.pairingState !== "paired" || !con.tunnelState || con.tunnelState === "unavailable") continue;
      const clean = (s) => String(s == null ? "" : s).replace(/[\t\r\n]+/g, " ");
      console.log([hw.udid, clean(dev.name), clean(hw.marketingName || hw.productType), clean(dev.osVersionNumber), clean(dev.developerModeStatus || "unknown")].join("\t"));
    }
  ' "${out}"
  local rc=$?
  rm -f "${out}"
  return "${rc}"
}

# Prints the UDID; the reason goes to stderr. Exit as documented above.
pick() {
  local wanted devices count line
  wanted="$(sy_owner_local iosDevice)"
  # Off until the owner switches it on for this machine: a run puts a build on a personal device.
  if [ -z "${wanted}" ] || [ "${wanted}" = "off" ]; then
    echo "real-device tests are not switched on for this machine (iosDevice in gloop.local.json: \"auto\" for the one attached device, or a device; owner step ios-device)" >&2; return 1
  fi
  if [ "${wanted}" = "auto" ]; then wanted=""; fi
  devices="$(attached)" || { echo "xcrun devicectl could not list devices (Xcode 15 or newer is needed)" >&2; return 2; }
  if [ -z "${devices}" ]; then echo "no iPhone or iPad is attached" >&2; return 1; fi
  if [ -n "${wanted}" ]; then
    line="$(printf '%s\n' "${devices}" | awk -F '\t' -v w="${wanted}" '$1 == w || $2 == w { print; exit }')"
    if [ -z "${line}" ]; then echo "the device named in gloop.local.json (iosDevice) is not attached" >&2; return 1; fi
  else
    count="$(printf '%s\n' "${devices}" | wc -l | tr -d ' ')"
    if [ "${count}" -gt 1 ]; then
      echo "${count} devices are attached and gloop.local.json does not say which one to test on. Set iosDevice to one of these names (or its UDID from: device.sh list):" >&2
      printf '%s\n' "${devices}" | awk -F '\t' '{ print "  " $2 " (" $3 ", iOS " $4 ")" }' >&2
      return 2
    fi
    line="${devices}"
  fi
  if [ "$(printf '%s' "${line}" | cut -f5)" = "disabled" ]; then
    echo "Developer Mode is off on \"$(printf '%s' "${line}" | cut -f2)\": on the device, Settings > Privacy & Security > Developer Mode, then restart it" >&2
    return 2
  fi
  printf '%s\n' "$(printf '%s' "${line}" | cut -f1)"
}

# 0 locked · 1 not locked or unknown (an unknown state is left for the test run to find out)
locked() {
  local out rc
  out="$(mktemp "${TMPDIR:-/tmp}/gloop-lock.XXXXXX")" || return 1
  xcrun devicectl device info lockState --device "${1}" --timeout 15 --json-output "${out}" >/dev/null 2>&1
  node -e '
    let doc;
    try { doc = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch { process.exit(1); }
    process.exit(doc.result && doc.result.passcodeRequired === true ? 0 : 1);
  ' "${out}"
  rc=$?
  rm -f "${out}"
  return "${rc}"
}

case "${action}" in
  list)
    devices="$(attached)" || sy_die "xcrun devicectl could not list devices (Xcode 15 or newer is needed)"
    [ -n "${devices}" ] || { echo "no iPhone or iPad is attached"; exit 0; }
    printf '%s\n' "${devices}" | awk -F '\t' '{ print $1 "\t" $2 "\t" $3 "\tiOS " $4 "\tDeveloper Mode " $5 }' ;;
  pick)
    pick ;;
  probe)
    reason="$(pick 2>&1 >/dev/null)"; rc=$?
    # 2 is the owner's to settle: the gate runs and says so in red, so it is not passed over in silence.
    if [ "${rc}" -eq 1 ]; then echo "${reason}"; exit 1; fi
    if [ "${rc}" -eq 0 ]; then
      udid="$(pick 2>/dev/null)"
      if locked "${udid}"; then echo "the attached device is locked; unlock it to test on it"; exit 1; fi
    fi
    exit 0 ;;
  clean)
    suffix="$(sy_device_suffix)"
    [ -n "${suffix}" ] || sy_die "the device build uses the app's own bundle id here (iosDeviceReplaceApp), so the app on the device is the real one; it is not removed by a script"
    udid="$(pick)" || exit 1
    bundle="$(sy_bundle)"
    [ -n "${bundle}" ] || sy_die "PRODUCT_BUNDLE_IDENTIFIER not found in apps/ios/project.yml"
    for id in "${bundle}${suffix}" "${bundle}.uitests.xctrunner"; do
      if xcrun devicectl device uninstall app --device "${udid}" "${id}" >/dev/null 2>&1; then echo "removed ${id}"; else echo "not installed (or not removable): ${id}"; fi
    done ;;
esac
