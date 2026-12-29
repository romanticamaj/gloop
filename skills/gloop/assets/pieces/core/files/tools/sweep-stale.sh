#!/usr/bin/env bash
# gloop-engine
# Finds test and build processes of THIS repo that are dead weight: their working directory is gone (the
# worktree was removed) or they have run for a long time with no CPU use.
#   bash tools/gloop/sweep-stale.sh            list only
#   bash tools/gloop/sweep-stale.sh --kill     list and stop them
# Only processes whose working directory is inside this repo (its worktrees included) are touched. Build
# daemons shared by the machine are never matched. Other projects' processes are never touched.
# Tunables: GLOOP_SWEEP_PATTERN (extended regex over the command line), GLOOP_STALE_MIN (minutes, 60),
#           GLOOP_STALE_SAMPLE (seconds between the two CPU readings, 20), GLOOP_SWEEP_ROOT.
# Exit: 0 · 2 usage error.
# Prevents: orphaned builds from a dead session holding devices, CPU and disk for hours.
set -uo pipefail
KILL=0
while [[ ${#} -gt 0 ]]; do
  case "${1}" in
    --kill) KILL=1; shift ;;
    *) echo "sweep-stale.sh: unknown argument ${1}" >&2; echo "usage: bash tools/gloop/sweep-stale.sh [--kill]" >&2; exit 2 ;;
  esac
done
HERE="$(cd "$(dirname "${0}")" && pwd)"
MAIN="$(git -C "${HERE}" worktree list --porcelain 2>/dev/null | awk '/^worktree /{sub(/^worktree /,""); print; exit}')"
MAIN="${GLOOP_SWEEP_ROOT:-${MAIN:-$(cd "${HERE}/../.." && pwd)}}"
MIN="${GLOOP_STALE_MIN:-60}"
SAMPLE="${GLOOP_STALE_SAMPLE:-20}"
PATTERN="${GLOOP_SWEEP_PATTERN:-xcodebuild (test|build-for-testing|test-without-building)|swift-test|swift test|GradleWrapperMain|adb .*shell am instrument|node --test|playwright test}"

etime_min() {   # ps etime [[dd-]hh:]mm:ss -> minutes
  echo "${1}" | awk -F'[-:]' '{ if (NF==4) print $1*1440+$2*60+$3; else if (NF==3) print $1*60+$2; else print $1+0 }'
}
cputime() { ps -o time= -p "${1}" 2>/dev/null | tr -d ' '; }
cwd_of() {
  if [[ -e "/proc/${1}/cwd" ]]; then readlink "/proc/${1}/cwd" 2>/dev/null | sed 's/ (deleted)$//'
  else lsof -a -p "${1}" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; fi
}

under_live_gate() {   # 0 when an ancestor is a running with-locks.sh or watch.sh: that gate's own watchdog owns this process
  local p="${1}" n=0 parent cmd
  while (( n < 25 )); do
    parent="$(ps -o ppid= -p "${p}" 2>/dev/null | tr -d ' ')"
    [[ -n "${parent}" && "${parent}" != "0" && "${parent}" != "1" ]] || return 1
    cmd="$(ps -o command= -p "${parent}" 2>/dev/null)"
    # Only a shell that runs the script itself counts, not a command line that merely mentions its name.
    if [[ "${cmd}" =~ ^([^[:space:]]*/)?(bash|sh)[[:space:]]+(-[^[:space:]]+[[:space:]]+)*([^[:space:]]*/)?(with-locks|watch)\.sh([[:space:]]|$) ]]; then return 0; fi
    p="${parent}"; n=$((n + 1))
  done
  return 1
}

found=0
while read -r pid et; do
  [[ -n "${pid}" && "${pid}" != "${$}" ]] || continue
  cwd="$(cwd_of "${pid}")"
  [[ -n "${cwd}" ]] || continue
  case "${cwd}" in "${MAIN}"|"${MAIN}"/*|"/private${MAIN}"|"/private${MAIN}"/*) ;; *) continue ;; esac
  reason=""
  if [[ ! -d "${cwd}" ]]; then reason="working directory is gone (orphan)"
  elif (( $(etime_min "${et}") >= MIN )); then
    a="$(cputime "${pid}")"; sleep "${SAMPLE}"; b="$(cputime "${pid}")"
    [[ -n "${a}" && "${a}" == "${b}" ]] && reason="running for ${et}, no CPU use in ${SAMPLE} s"
  fi
  [[ -n "${reason}" ]] || continue
  if under_live_gate "${pid}"; then echo "kept: pid ${pid} | ${reason}, but it runs under a live gate (its watchdog decides) | ${cwd}"; continue; fi
  found=1
  echo "stale: pid ${pid} | ${reason} | $(ps -o command= -p "${pid}" | cut -c1-120) | ${cwd}"
  if [[ ${KILL} -eq 1 ]]; then
    pkill -TERM -P "${pid}" 2>/dev/null; kill -TERM "${pid}" 2>/dev/null; sleep 2; kill -KILL "${pid}" 2>/dev/null
    echo "  stopped"
  fi
done < <(ps -axo pid=,etime=,command= | grep -E "${PATTERN}" | grep -v -E 'grep|sweep-stale' | awk '{print $1, $2}')
[[ ${found} -eq 1 ]] || echo "no stale test processes"
exit 0
