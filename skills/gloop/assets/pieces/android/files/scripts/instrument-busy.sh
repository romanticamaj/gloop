# gloop-engine android@0.1.0 — do not edit here; fix it in the gloop skill
# Is an instrumented test run in progress on this emulator? Exit 0 = busy, exit 1 = free.
#   bash apps/android/scripts/instrument-busy.sh "$(bash apps/android/scripts/emu.sh serial phone)"
# Counts only processes whose executable is adb and whose command is `adb [-s <serial>] shell am instrument`.
# A run aimed at another serial does not count; a run without -s does (it may hit any device).
# A process that merely has "am instrument" somewhere in its command line (a wrapper shell, a watchdog, tail,
# grep) does not count: matching the substring made a gate wait twenty minutes for nothing.
# For tests: GLOOP_INSTRUMENT_PS replaces the output of `ps -axo pid=,command=`.
set -u
[ $# -eq 1 ] || { echo "usage: instrument-busy.sh <serial>" >&2; exit 2; }
serial="${1}"
if [ -n "${GLOOP_INSTRUMENT_PS+x}" ]; then list="${GLOOP_INSTRUMENT_PS}"; else list="$(ps -axo pid=,command=)"; fi
awk -v want="${serial}" '
  {
    exe = $(2); sub(/.*\//, "", exe)
    if (exe != "adb") next
    s = ""; i = 3
    while (i <= NF && $(i) ~ /^-/) {
      if ($(i) == "-s" || $(i) == "-H" || $(i) == "-P" || $(i) == "-t") { if ($(i) == "-s") s = $(i+1); i += 2 } else i++
    }
    if ($(i) != "shell") next
    rest = ""; for (j = i + 1; j <= NF; j++) rest = rest " " $(j)
    if (rest !~ /^ am instrument( |$)/) next
    if (s == "" || s == want) { busy = 1; exit }
  }
  END { exit busy ? 0 : 1 }
' <<EOF_LIST
${list}
EOF_LIST
