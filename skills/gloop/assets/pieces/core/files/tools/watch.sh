#!/usr/bin/env bash
# gloop-engine
# Watchdog for long test and build commands: when the command is stuck it is killed, cleaned up and run once more.
#   bash tools/gloop/watch.sh --name <n> --log <file> [--append] [--stall <s>=900] [--max <s>=5400] \
#        [--retries <n>=1] [--on-hang '<cleanup command>'] -- <cmd> [args…]
#   bash tools/gloop/watch.sh --report        summary of recorded hangs
# Stuck = the log did not grow AND the CPU time of the whole process group did not move for --stall seconds,
# or the total time passed --max. Then: TERM the group (KILL after 10 s), run --on-hang, run the command again.
# A command that ends by itself with a non-zero exit is a real red and is never retried.
# Exit: the command's own exit code · 124 still stuck after the retries · 2 usage error.
# Each hang is appended to .gloop/hangs.log, and its count is left in <log>.hang for check.mjs.
# Prevents: a build or UI test sitting at 0% CPU for hours while an agent waits for its result.
set -uo pipefail
ROOT="${GLOOP_ROOT:-$(cd "$(dirname "${0}")/../.." && pwd)}"
HANGS="${GLOOP_HANGS_LOG:-${ROOT}/.gloop/hangs.log}"
USAGE="usage: bash tools/gloop/watch.sh --name N --log FILE [--append] [--stall S] [--max S] [--retries N] [--on-hang CMD] -- cmd…"

if [[ "${1:-}" == --report ]]; then
  [[ -s "${HANGS}" ]] || { echo "no hangs recorded"; exit 0; }
  echo "hangs by name:"; grep -E '^## ' "${HANGS}" | awk -F' [|] ' '{print $2}' | sort | uniq -c | sort -rn
  echo; echo "last 5:"; grep -E '^## ' "${HANGS}" | tail -5; exit 0
fi

NAME="" LOG="" APPEND=0 STALL=900 MAX=5400 RETRIES=1 ON_HANG=""
while [[ ${#} -gt 0 ]]; do
  case "${1}" in
    --name) NAME="${2:-}"; shift 2 ;;
    --log) LOG="${2:-}"; shift 2 ;;
    --append) APPEND=1; shift ;;
    --stall) STALL="${2:-}"; shift 2 ;;
    --max) MAX="${2:-}"; shift 2 ;;
    --retries) RETRIES="${2:-}"; shift 2 ;;
    --on-hang) ON_HANG="${2:-}"; shift 2 ;;
    --) shift; break ;;
    *) echo "watch.sh: unknown argument ${1}" >&2; echo "${USAGE}" >&2; exit 2 ;;
  esac
done
[[ -n "${LOG}" && ${#} -gt 0 ]] || { echo "${USAGE}" >&2; exit 2; }
for n in "${STALL}" "${MAX}" "${RETRIES}"; do
  [[ "${n}" =~ ^[0-9]+$ ]] || { echo "watch.sh: --stall, --max and --retries take whole numbers" >&2; exit 2; }
done
NAME="${NAME:-$(basename "${1}")}"
POLL="${GLOOP_WATCH_POLL:-15}"
(( POLL > STALL )) && POLL="${STALL}"
(( POLL < 1 )) && POLL=1
mkdir -p "$(dirname "${LOG}")" "$(dirname "${HANGS}")"
[[ ${APPEND} -eq 1 ]] || : >"${LOG}"
rm -f "${LOG}.hang"

group_cpu() {   # pid and accumulated CPU time of every process in the group; any change means it is working
  if [[ -r /proc/self/stat ]]; then
    # Linux: ps reports whole seconds, too coarse for a short --stall. /proc has clock ticks, and counts the
    # time of children that already ended (a loop that only starts short programs is working too).
    local p
    for p in $(ps -axo pgid=,pid= 2>/dev/null | awk -v g="${1}" '$1==g{print $2}'); do
      awk -v p="${p}" '{ sub(/^.*\) /, ""); print p, $12 + $13 + $14 + $15 }' "/proc/${p}/stat" 2>/dev/null || true
    done | sort
  else
    ps -axo pgid=,pid=,time= 2>/dev/null | awk -v g="${1}" '$1==g{print $2,$3}' | sort
  fi
}
log_size() { wc -c <"${LOG}" 2>/dev/null | tr -d ' ' || echo 0; }

kill_group() {
  kill -TERM -- "-${1}" 2>/dev/null
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do group_cpu "${1}" | grep -q . || return 0; sleep 1; done
  kill -KILL -- "-${1}" 2>/dev/null; sleep 1
}

attempt=0
while :; do
  attempt=$((attempt + 1))
  # Own process group, so the whole tree (build tool children, wrappers, device tools) stops together.
  perl -e 'setpgrp(0,0); exec @ARGV or die "exec: $!\n"' -- "${@}" >>"${LOG}" 2>&1 &
  pid=${!}
  start=$(date +%s); last_change=${start}; last_size=$(log_size); last_cpu=$(group_cpu "${pid}"); why=""
  nap=1   # look often at first so a quick command returns quickly, then settle at the poll interval
  while kill -0 "${pid}" 2>/dev/null; do
    sleep "${nap}"
    if (( nap < POLL )); then nap=$((nap * 2)); (( nap > POLL )) && nap="${POLL}"; fi
    kill -0 "${pid}" 2>/dev/null || break
    now=$(date +%s); size=$(log_size); cpu=$(group_cpu "${pid}")
    if [[ "${size}" != "${last_size}" || "${cpu}" != "${last_cpu}" ]]; then last_change=${now}; last_size=${size}; last_cpu=${cpu}; fi
    if (( now - last_change >= STALL )); then why="no output and no CPU use for $((now - last_change)) s"; break; fi
    if (( now - start >= MAX )); then why="total time passed ${MAX} s"; break; fi
  done
  if [[ -z "${why}" ]]; then wait "${pid}"; exit ${?}; fi

  kill_group "${pid}"; wait "${pid}" 2>/dev/null
  echo "${attempt}" >"${LOG}.hang"
  {
    printf '## %s | %s | attempt %s | %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "${NAME}" "${attempt}" "${why}"
    printf 'cwd: %s\ncmd: %s\nlog: %s\nlast 15 lines:\n' "${PWD}" "${*}" "${LOG}"
    tail -15 "${LOG}" | sed 's/^/    /'; echo
  } >>"${HANGS}"
  echo "watch.sh: ${NAME} is stuck (${why}); killed. Recorded in ${HANGS}" >&2
  if [[ -n "${ON_HANG}" ]]; then echo "  cleanup: ${ON_HANG}" >&2; bash -c "${ON_HANG}" >>"${LOG}" 2>&1 || true; fi
  if (( attempt > RETRIES )); then echo "watch.sh: ${NAME} still stuck after ${RETRIES} retry" >&2; exit 124; fi
  echo "  running ${NAME} again (attempt $((attempt + 1)))" >&2
  printf '\n===== watch.sh: run again after a hang (attempt %s) =====\n' "$((attempt + 1))" >>"${LOG}"
done
