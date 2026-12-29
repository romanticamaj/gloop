# gloop-engine android@0.1.0 — do not edit here; fix it in the gloop skill
# The project's own Android emulators, each on its own fixed console port. Never the default serial that the
# first emulator on a machine gets: other sessions use it, take the foreground and change settings.
#
#   bash apps/android/scripts/emu.sh boot [phone|tablet]      start if not running, wait until booted, print the serial
#   bash apps/android/scripts/emu.sh serial [phone|tablet]    print the serial (emulator-<port>)
#   bash apps/android/scripts/emu.sh kill [phone|tablet]      stop this one emulator
#   bash apps/android/scripts/emu.sh create [phone|tablet]    create the AVD from an installed system image
#   bash apps/android/scripts/emu.sh image                    read-only: print the installed system image create would use;
#                                                             exit 1 when none is installed. Creates and starts nothing.
#   bash apps/android/scripts/emu.sh check-fg [phone|tablet]  exit 3 unless the launcher or this app is in front
#   bash apps/android/scripts/emu.sh launch [phone|tablet] [NAME=value …]   start the installed debug app with test hooks
#   bash apps/android/scripts/emu.sh screenshot [phone|tablet] <file.png>   save what the emulator shows now
#   bash apps/android/scripts/emu.sh delete [phone|tablet]    stop this one emulator and delete its AVD
#
# A newly created AVD shows a welcome sheet for some seconds after its first boot. `boot` waits until the
# launcher (or this app) is in front when it started the emulator itself (GLOOP_EMU_SETTLE_TIMEOUT, default
# 120 s; after two thirds of it, it presses HOME once). An emulator that was already running is not waited for:
# a foreign app in front there is another session's work, and check-fg reports it.
#
# From gloop.local.json (`doctor.mjs --allocate` picks free ones): androidAvdPhone, androidAvdTablet (AVD
# names), androidPortPhone, androidPortTablet (even console ports, 5554 to 5682, used by no other project).
# Optional, for create: androidAvdPhoneDevice (default pixel_7), androidAvdTabletDevice (default pixel_tablet;
# ids from `avdmanager list device -c`), androidSystemImage (default: the newest installed google_apis image for
# this machine's CPU). create never downloads anything.
# GLOOP_EMU_ARGS adds emulator flags (for example "-no-window" on a machine nobody watches).
set -uo pipefail
. "$(dirname "$0")/lib.sh"

usage() { echo "usage: emu.sh <boot|serial|kill|create|check-fg|delete> [phone|tablet]   |   emu.sh image   |   emu.sh launch [phone|tablet] [NAME=value …]   |   emu.sh screenshot [phone|tablet] <file.png>" >&2; exit 2; }
action="${1:-}"; [ $# -ge 1 ] && shift
case "${1:-}" in phone|tablet) device="${1}"; shift ;; *) device="phone" ;; esac
case "${action}" in
  boot|serial|kill|create|check-fg|delete|image) [ $# -eq 0 ] || usage ;;
  screenshot) [ $# -eq 1 ] || usage ;;
  launch) for pair in "$@"; do case "${pair}" in [A-Z]*=*) ;; *) usage ;; esac; done ;;
  *) usage ;;
esac
case "${device}" in
  phone) avd="$(sy_local androidAvdPhone)"; port="$(sy_local androidPortPhone)"; profile="$(sy_local androidAvdPhoneDevice pixel_7)" ;;
  tablet) avd="$(sy_local androidAvdTablet)"; port="$(sy_local androidPortTablet)"; profile="$(sy_local androidAvdTabletDevice pixel_tablet)" ;;
  *) usage ;;
esac
[ -n "${avd}" ] || sy_die "the AVD name for ${device} is not set in gloop.local.json. Run: node tools/gloop/doctor.mjs --allocate" 2
case "${port}" in
  ''|*[!0-9]*) sy_die "the emulator port for ${device} is not set in gloop.local.json. Run: node tools/gloop/doctor.mjs --allocate" 2 ;;
esac
if [ "${port}" -lt 5554 ] || [ "${port}" -gt 5682 ] || [ $((port % 2)) -ne 0 ]; then
  sy_die "emulator console port ${port} is not an even number from 5554 to 5682" 2
fi
serial="emulator-${port}"
sdk="$(sy_sdk)"

# No `grep -q`: it stops reading at the first match, adb dies of SIGPIPE and pipefail then reports "not running".
avd_exists() { "${sdk}/emulator/emulator" -list-avds 2>/dev/null | grep -x "${avd}" >/dev/null; }
running() { sy_adb devices | grep "^${serial}[[:space:]]*device" >/dev/null; }
# The AVD that really sits on our port. Another project's emulator there must never be used or killed.
avd_on_port() { sy_adb -s "${serial}" emu avd name 2>/dev/null | head -1 | tr -d '\r'; }
ours_or_die() {
  local actual
  actual="$(avd_on_port)"
  [ "${actual}" = "${avd}" ] || sy_die "${serial} is \"${actual}\", not this project's \"${avd}\". Choose another port in gloop.local.json; the running emulator was left alone." 3
}
front_line() { sy_adb -s "${serial}" shell dumpsys activity activities 2>/dev/null | grep -m1 -E 'ResumedActivity|topResumedActivity' || true; }
# 0 when the launcher or this project's app is in front.
front_is_ours() {
  local package="${1}" front="${2}"
  case "${front}" in *"${package}/"*|*launcher*|*Launcher*) return 0 ;; esac
  return 1
}

# Sets ${image} to the system image an AVD is created from: androidSystemImage in the machine file, otherwise the
# newest installed google_apis image for this CPU. Dies when it is not installed; never downloads.
pick_image() {
  image="$(sy_local androidSystemImage)"
  if [ -z "${image}" ]; then
    case "$(uname -m)" in arm64|aarch64) abi=arm64-v8a ;; *) abi=x86_64 ;; esac
    api="$(ls -d "${sdk}"/system-images/android-*/google_apis/"${abi}" 2>/dev/null | sed -n 's|.*/android-\([0-9][0-9]*\)/google_apis/.*|\1|p' | sort -n | tail -1)"
    [ -n "${api}" ] || sy_die "no google_apis system image for ${abi} is installed under ${sdk}/system-images. Install one in Android Studio's SDK Manager; this script does not download."
    image="system-images;android-${api};google_apis;${abi}"
  fi
  image_dir="${sdk}/$(echo "${image}" | tr ';' '/')"
  [ -d "${image_dir}" ] || sy_die "system image ${image} is not installed (${image_dir}). Install it in Android Studio's SDK Manager; this script does not download."
}

case "${action}" in
  serial) echo "${serial}" ;;
  image) pick_image; echo "system image installed: ${image}" ;;
  create)
    if avd_exists; then echo "AVD ${avd} exists"; exit 0; fi
    pick_image
    avdmanager="${GLOOP_AVDMANAGER:-${sdk}/cmdline-tools/latest/bin/avdmanager}"
    echo no | "${avdmanager}" create avd -n "${avd}" -k "${image}" -d "${profile}" >&2 || sy_die "avdmanager could not create ${avd}"
    echo "created AVD ${avd}" ;;
  boot)
    started=0
    if running; then
      ours_or_die
    else
      started=1
      avd_exists || sy_die "AVD ${avd} does not exist; run: emu.sh create ${device}"
      mkdir -p "${SY_ROOT}/.gloop/logs"
      # shellcheck disable=SC2086
      nohup "${sdk}/emulator/emulator" -avd "${avd}" -port "${port}" -no-snapshot-save -no-boot-anim ${GLOOP_EMU_ARGS:-} \
        >"${SY_ROOT}/.gloop/logs/emulator-${port}.log" 2>&1 &
    fi
    limit="${GLOOP_EMU_BOOT_TIMEOUT:-300}"; waited=0
    until [ "$(sy_adb -s "${serial}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do
      if [ "${waited}" -ge "${limit}" ]; then
        echo "error: ${serial} did not finish booting within ${limit} s (log: .gloop/logs/emulator-${port}.log)" >&2; exit 124
      fi
      sleep 3; waited=$((waited + 3))
    done
    ours_or_die
    if [ "${started}" -eq 1 ]; then
      # First boot of a new AVD: a welcome sheet sits in front for a while. Wait for the launcher.
      settle="${GLOOP_EMU_SETTLE_TIMEOUT:-120}"; poll="${GLOOP_EMU_SETTLE_POLL:-2}"; waited=0; pressed=0
      package="$(sy_package)"
      until front_is_ours "${package}" "$(front_line)"; do
        if [ "${waited}" -ge "${settle}" ]; then
          echo "warning: ${serial} booted, but neither the launcher nor this app came to the front within ${settle} s" >&2; break
        fi
        if [ "${pressed}" -eq 0 ] && [ $((waited * 3)) -ge $((settle * 2)) ]; then
          sy_adb -s "${serial}" shell input keyevent KEYCODE_HOME >/dev/null 2>&1 || true; pressed=1
        fi
        sleep "${poll}"; waited=$((waited + poll))
      done
    fi
    # An emulator that has been up for days stops answering in the middle of a long run.
    days="$(sy_adb -s "${serial}" shell uptime 2>/dev/null | sed -n 's/.* up \([0-9][0-9]*\) day.*/\1/p')"
    if [ -n "${days}" ] && [ "${days}" -ge 3 ]; then
      echo "warning: ${serial} has been up ${days} days; restart it before a long run (emu.sh kill ${device}, emu.sh boot ${device})" >&2
    fi
    echo "${serial}" ;;
  check-fg)
    package="$(sy_package)"
    front="$(front_line)"
    if front_is_ours "${package}" "${front}"; then echo "ok: ${front}"
    else echo "error: the foreground on ${serial} is neither this app nor the launcher: ${front}" >&2; exit 3; fi ;;
  launch)
    # Looking at the app by hand: the debug build that the last UI run installed, started with the same hooks
    # the tests use (RESET=YES TODAY=2026-01-15 DATA_BASE=http://10.0.2.2:<fixture port> …).
    running || sy_die "${serial} is not running; run: emu.sh boot ${device}"
    ours_or_die
    package="$(sy_package)"
    # The hook prefix, from the one place the app reads it.
    prefix="$(sed -n 's/^[[:space:]]*const val ARG[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "${SY_ANDROID_DIR}/domain/src/main/kotlin/AppNamespace.kt" 2>/dev/null | head -1)"
    [ -n "${prefix}" ] || prefix="$(sy_config argPrefix "$(sy_config slug)")"
    set -- "$@" --
    extras=""
    while [ "${1}" != "--" ]; do extras="${extras} --es '${prefix}_${1%%=*}' '${1#*=}'"; shift; done
    sy_adb -s "${serial}" shell "am start -S -W -n '${package}/.MainActivity'${extras}" || sy_die "could not start ${package} on ${serial} (is the debug build installed? run the UI gate once)" ;;
  screenshot)
    running || sy_die "${serial} is not running; run: emu.sh boot ${device}"
    ours_or_die
    out="${1}"
    mkdir -p "$(dirname "${out}")"
    sy_adb -s "${serial}" exec-out screencap -p >"${out}" || sy_die "screencap failed on ${serial}"
    [ -s "${out}" ] || sy_die "screencap wrote an empty file"
    echo "${out}" ;;
  kill)
    if running; then ours_or_die; sy_adb -s "${serial}" emu kill >/dev/null 2>&1 || true; fi ;;
  delete)
    # Only the AVD with this project's configured name, and only an emulator that is that AVD.
    if running; then
      ours_or_die
      sy_adb -s "${serial}" emu kill >/dev/null 2>&1 || true
      waited=0
      while running && [ "${waited}" -lt "${GLOOP_EMU_STOP_TIMEOUT:-30}" ]; do sleep 2; waited=$((waited + 2)); done
    fi
    if avd_exists; then
      avdmanager="${GLOOP_AVDMANAGER:-${sdk}/cmdline-tools/latest/bin/avdmanager}"
      "${avdmanager}" delete avd -n "${avd}" >&2 || sy_die "avdmanager could not delete ${avd}"
      echo "deleted AVD ${avd}"
    else
      echo "AVD ${avd} does not exist"
    fi ;;
esac
