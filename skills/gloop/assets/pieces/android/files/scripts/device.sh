# gloop-engine android@0.2.0 — do not edit here; fix it in the gloop skill
# The real Android phone or tablet attached to this machine with USB debugging on.
#
#   bash apps/android/scripts/device.sh list     every attached real device: serial, model, Android version, state
#   bash apps/android/scripts/device.sh pick     print the serial of the device the UI tests use
#   bash apps/android/scripts/device.sh probe    for gates.json `when`: exit 0 there is a device to test on · exit 1 there is none
#   bash apps/android/scripts/device.sh clean    remove the test build and its test APK from the device
#
# Which device: `androidDevice` in gloop.local.json. Not set or "off": none, real-device tests are off on this
# machine (a run puts a build on a personal device, so the owner switches it on). "auto": the one attached
# real device; several attached is an error, never a guess. Otherwise a serial from `list`.
# An emulator is never a real device here, whatever its serial looks like.
# Exit of pick: 0 found · 1 nothing to test on (not switched on, none attached, the named one is away, locked)
#               · 2 something the owner has to settle (several devices, the debugging prompt not accepted).
# It only lists and asks; `clean` is the one action that changes the device, and it removes nothing but the
# two packages the UI gate installed.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: device.sh list|pick|probe|clean" >&2; exit 2; }
[ $# -eq 1 ] || usage
action="${1}"
case "${action}" in list|pick|probe|clean) ;; *) usage ;; esac

prop() { sy_timeout 10 sy_adb -s "${1}" shell getprop "${2}" 2>/dev/null | tr -d '\r'; }

# One line per attached real device: serial <TAB> state <TAB> model <TAB> Android version
attached() {
  local serial state rest model
  sy_adb devices -l 2>/dev/null | tail -n +2 | while read -r serial state rest; do
    [ -n "${serial}" ] || continue
    case "${serial}" in emulator-*) continue ;; esac
    if [ "${state}" = "device" ]; then
      # An emulator reached over the network has an address for a serial; its own properties give it away.
      if [ "$(prop "${serial}" ro.kernel.qemu)" = "1" ] || [ "$(prop "${serial}" ro.boot.qemu)" = "1" ]; then continue; fi
      printf '%s\t%s\t%s\t%s\n' "${serial}" "${state}" "$(prop "${serial}" ro.product.model)" "$(prop "${serial}" ro.build.version.release)"
    else
      model="$(printf '%s' "${rest}" | sed -n 's/.*model:\([^ ]*\).*/\1/p')"
      printf '%s\t%s\t%s\t%s\n' "${serial}" "${state}" "${model}" ""
    fi
  done
}

# Prints the serial; the reason goes to stderr. Exit as documented above.
pick() {
  local wanted devices count line state
  wanted="$(sy_owner_local androidDevice)"
  # Off until the owner switches it on for this machine: a run puts a build on a personal device.
  if [ -z "${wanted}" ] || [ "${wanted}" = "off" ]; then
    echo "real-device tests are not switched on for this machine (androidDevice in gloop.local.json: \"auto\" for the one attached device, or a device; owner step android-device)" >&2; return 1
  fi
  if [ "${wanted}" = "auto" ]; then wanted=""; fi
  devices="$(attached)"
  if [ -z "${devices}" ]; then echo "no Android phone or tablet is attached" >&2; return 1; fi
  if [ -n "${wanted}" ]; then
    line="$(printf '%s\n' "${devices}" | awk -F '\t' -v w="${wanted}" '$1 == w { print; exit }')"
    if [ -z "${line}" ]; then echo "the device named in gloop.local.json (androidDevice) is not attached" >&2; return 1; fi
  else
    count="$(printf '%s\n' "${devices}" | wc -l | tr -d ' ')"
    if [ "${count}" -gt 1 ]; then
      echo "${count} devices are attached and gloop.local.json does not say which one to test on. Set androidDevice to one of these serials:" >&2
      printf '%s\n' "${devices}" | awk -F '\t' '{ print "  " $1 " (" $3 ")" }' >&2
      return 2
    fi
    line="${devices}"
  fi
  state="$(printf '%s' "${line}" | cut -f2)"
  case "${state}" in
    device) ;;
    unauthorized) echo "the attached device has not accepted this computer: unlock it and accept the USB debugging prompt" >&2; return 2 ;;
    *) echo "the attached device is ${state}, not ready for adb" >&2; return 2 ;;
  esac
  printf '%s\n' "$(printf '%s' "${line}" | cut -f1)"
}

# 0 the lock screen is showing · 1 it is not, or it cannot be told (then the test run finds out)
locked() {
  sy_timeout 10 sy_adb -s "${1}" shell dumpsys window 2>/dev/null | grep -Eq 'mDreamingLockscreen=true|mShowingLockscreen=true|mKeyguardShowing=true|isKeyguardShowing=true'
}

case "${action}" in
  list)
    devices="$(attached)"
    [ -n "${devices}" ] || { echo "no Android phone or tablet is attached"; exit 0; }
    printf '%s\n' "${devices}" | awk -F '\t' '{ print $1 "\t" $3 "\tAndroid " $4 "\t" $2 }' ;;
  pick)
    pick ;;
  probe)
    reason="$(pick 2>&1 >/dev/null)"; rc=$?
    # 2 is the owner's to settle: the gate runs and says so in red, so it is not passed over in silence.
    if [ "${rc}" -eq 1 ]; then echo "${reason}"; exit 1; fi
    if [ "${rc}" -eq 0 ]; then
      serial="$(pick 2>/dev/null)"
      if locked "${serial}"; then echo "the attached device is locked; unlock it to test on it"; exit 1; fi
    fi
    exit 0 ;;
  clean)
    suffix="$(sy_device_suffix)"
    [ -n "${suffix}" ] || sy_die "the device build uses the app's own application id here (androidDeviceReplaceApp), so the app on the device is the real one; it is not removed by a script"
    serial="$(pick)" || exit 1
    package="$(sy_package)"
    [ -n "${package}" ] || sy_die "applicationId not found in app/build.gradle.kts"
    for id in "${package}${suffix}" "${package}${suffix}.test"; do
      if sy_timeout 60 sy_adb -s "${serial}" uninstall "${id}" >/dev/null 2>&1; then echo "removed ${id}"; else echo "not installed: ${id}"; fi
    done ;;
esac
