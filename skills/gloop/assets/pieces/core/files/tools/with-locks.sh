#!/usr/bin/env bash
# gloop-engine
# Runs a command only while holding every named lock, and releases only its own locks when the command ends.
#   bash tools/gloop/with-locks.sh [--wait <s>=7200] [--poll <s>=20] <lock>… -- <cmd…>
#   bash tools/gloop/with-locks.sh --path <lock>      print the lock directory for a name (used by doctor)
# A lock is a directory (mkdir is atomic) under GLOOP_LOCK_DIR (default ~/.gloop/locks, this user's own,
# mode 0700; a lock directory that is a symlink or belongs to another user is refused):
#   machine-<name>   shared by every gloop project of this user on this machine (for example machine-heavy-build)
#   <name>           scoped to this project: <slug>--<name>.lock (devices, fixture ports)
# Order: device locks first, machine-heavy-build last.
# Rules:
#   - All or nothing: if one lock is busy, the locks taken in this round are released before waiting.
#   - Busy locks are retried every --poll seconds for at most --wait seconds, then exit 75. Never taken by force.
#   - Stale locks: the owner file records pid, start time and the command's process group. A lock is reclaimed
#     only when both are gone. A lock without an owner file (made by hand) is never touched.
#   - Locks already held by an outer with-locks.sh (GLOOP_HELD_LOCKS) are reused, not taken again.
#   - The command runs in its own process group. On TERM/INT/HUP the whole process tree is stopped before the
#     locks are released. Background processes the command leaves behind are stopped too.
#   - A detached guard process cleans up when with-locks.sh itself is killed with SIGKILL or its parent dies.
# Exit: the command's exit code · 75 busy · 130 interrupted · 2 usage error.
# Prevents: two agents driving one simulator or one build cache; locks left behind by killed sessions;
#           orphaned test servers that outlive their gate.
set -uo pipefail
SELF="$(cd "$(dirname "${0}")" && pwd)/$(basename "${0}")"
LOCK_DIR="${GLOOP_LOCK_DIR:-${HOME}/.gloop/locks}"
USAGE="usage: bash tools/gloop/with-locks.sh [--wait S] [--poll S] <lock>… -- <cmd…>"

project_slug() {
  if [[ -n "${GLOOP_SLUG:-}" ]]; then echo "${GLOOP_SLUG}"; return; fi
  local cfg
  cfg="$(cd "$(dirname "${SELF}")/../.." && pwd)/gloop.config.json"
  sed -n 's/.*"slug"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "${cfg}" 2>/dev/null | head -1
}
SLUG=""
lock_path() {   # machine-* is machine-wide; everything else belongs to this project
  case "${1}" in
    machine-*) echo "${LOCK_DIR}/${1}.lock" ;;
    *) [[ -n "${SLUG}" ]] || SLUG="$(project_slug)"
       [[ -n "${SLUG}" ]] || { echo "with-locks.sh: no project slug (gloop.config.json or GLOOP_SLUG) for lock ${1}" >&2; exit 2; }
       echo "${LOCK_DIR}/${SLUG}--${1}.lock" ;;
  esac
}

tree_of() {   # root group/pid -> every member, every descendant and the groups they are in (lines: pid pgid)
  ps -axo pid=,ppid=,pgid= 2>/dev/null | awk -v root="${1}" '
    { pid[NR]=$1; ppid[NR]=$2; pg[NR]=$3 }
    END { want[root]=1; grp[root]=1; changed=1
      while (changed) { changed=0
        for (i=1;i<=NR;i++) if (!(pid[i] in want) && ((ppid[i] in want) || (pg[i] in grp))) { want[pid[i]]=1; grp[pg[i]]=1; changed=1 } }
      for (i=1;i<=NR;i++) if (pid[i] in want) print pid[i], pg[i] }'
}
group_alive() { [[ -n "${1}" ]] && ps -axo pgid=,stat= 2>/dev/null | awk -v g="${1}" '$1==g && $2 !~ /^Z/{f=1} END{exit !f}'; }

kill_tree() {   # root group/pid, group that must survive: TERM the tree, wait up to 15 s, then KILL
  local root="${1}" keep="${2:-}" pids="" groups="" p g t left
  while read -r p g; do pids="${pids} ${p}"; [[ "${g}" != "${keep}" && " ${groups} " != *" ${g} "* ]] && groups="${groups} ${g}"; done < <(tree_of "${root}")
  for g in ${groups}; do kill -TERM -- "-${g}" 2>/dev/null; done
  for p in ${pids}; do kill -TERM "${p}" 2>/dev/null; done
  t=0
  while (( t < 150 )); do
    t=$((t + 1)); left=0
    for p in ${pids}; do kill -0 "${p}" 2>/dev/null && left=1; done
    for g in ${groups}; do group_alive "${g}" && left=1; done
    [[ ${left} -eq 0 ]] && return 0
    while read -r p g; do [[ " ${pids} " == *" ${p} "* ]] || pids="${pids} ${p}"; [[ "${g}" != "${keep}" && " ${groups} " != *" ${g} "* ]] && groups="${groups} ${g}"; done < <(tree_of "${root}")
    sleep 0.1
  done
  for g in ${groups}; do kill -KILL -- "-${g}" 2>/dev/null; done
  for p in ${pids}; do kill -KILL "${p}" 2>/dev/null; done
  return 0
}

if [[ "${1:-}" == --path ]]; then
  [[ ${#} -eq 2 ]] || { echo "usage: bash tools/gloop/with-locks.sh --path <lock>" >&2; exit 2; }
  lock_path "${2}"; exit 0
fi

if [[ "${1:-}" == --guard ]]; then   # --guard <with-locks pid> <its start time> <parent pid> <test group> <done flag> <lock dir>…
  shift; wl="${1}" wl_start="${2}" parent="${3}" pgid="${4}" done_flag="${5}"; shift 5
  wl_alive() { kill -0 "${wl}" 2>/dev/null && [[ "$(ps -o lstart= -p "${wl}" 2>/dev/null)" == "${wl_start}" ]]; }
  told=0
  while wl_alive; do
    if [[ ${told} -eq 0 ]] && ! kill -0 "${parent}" 2>/dev/null; then kill -TERM "${wl}" 2>/dev/null; told=1; fi
    sleep 1
  done
  if [[ ! -e "${done_flag}" ]]; then   # with-locks.sh did not finish normally (SIGKILL): the guard cleans up
    kill_tree "${pgid}"
    for d in "${@}"; do
      [[ "$(sed -n 's/^pid=//p' "${d}/owner" 2>/dev/null)" == "${wl}" ]] && { rm -f "${d}/owner"; rmdir "${d}" 2>/dev/null; }
    done
  fi
  rm -f "${done_flag}"; rmdir "$(dirname "${done_flag}")" 2>/dev/null; exit 0
fi

WAIT=7200; POLL="${GLOOP_LOCK_POLL:-20}"; names=()
while [[ ${#} -gt 0 ]]; do
  case "${1}" in
    --wait) WAIT="${2:-}"; shift 2 ;;
    --poll) POLL="${2:-}"; shift 2 ;;
    --) shift; break ;;
    -*) echo "with-locks.sh: unknown flag ${1}" >&2; echo "${USAGE}" >&2; exit 2 ;;
    *) names+=("${1}"); shift ;;
  esac
done
[[ ${#} -gt 0 ]] || { echo "${USAGE}" >&2; exit 2; }
[[ "${WAIT}" =~ ^[0-9]+$ && "${POLL}" =~ ^[0-9.]+$ ]] || { echo "with-locks.sh: --wait and --poll take numbers" >&2; exit 2; }
for n in ${names[@]+"${names[@]}"}; do
  [[ "${n}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "with-locks.sh: lock name ${n} must be lowercase letters, digits and '-'" >&2; exit 2; }
done
# The lock directory is this user's own. It is never followed through a symlink and never shared: a directory
# anyone can write lets another account hold or plant locks.
if [[ -L "${LOCK_DIR}" ]]; then echo "with-locks.sh: the lock directory ${LOCK_DIR} is a symlink; refusing to use it" >&2; exit 2; fi
if [[ ! -d "${LOCK_DIR}" ]]; then
  ( umask 077; mkdir -p "${LOCK_DIR}" ) 2>/dev/null && chmod 700 "${LOCK_DIR}" 2>/dev/null   # chmod only what this run created
fi
if [[ ! -d "${LOCK_DIR}" || -L "${LOCK_DIR}" || ! -O "${LOCK_DIR}" ]]; then echo "with-locks.sh: the lock directory ${LOCK_DIR} is missing or belongs to another user; refusing to use it" >&2; exit 2; fi
if [[ -n "$(find "${LOCK_DIR}" -maxdepth 0 \( -perm -020 -o -perm -002 \) 2>/dev/null)" ]]; then echo "with-locks.sh: the lock directory ${LOCK_DIR} can be written by other users; refusing to use it (chmod 700 it)" >&2; exit 2; fi

sig=""
trap 'sig=TERM' TERM; trap 'sig=INT' INT; trap 'sig=HUP' HUP   # only noted here; handled at safe points

held=" ${GLOOP_HELD_LOCKS:-} "
need=()   # lock directories still to take
for n in ${names[@]+"${names[@]}"}; do
  d="$(lock_path "${n}")" || exit 2
  [[ "${held}" == *" ${d} "* ]] || need+=("${d}")
done
mine=()
child=""
MY_START="$(ps -o lstart= -p ${$} 2>/dev/null)"
CMDLINE="${*}"

release() {
  local d
  for d in ${mine[@]+"${mine[@]}"}; do rm -f "${d}/owner"; rmdir "${d}" 2>/dev/null; done
  mine=()
}
trap release EXIT

write_owner() {   # lock directory, process group of the command (empty before it starts)
  printf 'pid=%s\nstart=%s\npgid=%s\ncmd=%s\ncwd=%s\nat=%s\n' "${$}" "${MY_START}" "${2:-}" "${CMDLINE}" "${PWD}" "$(date '+%F %T')" \
    >"${1}/owner.tmp" 2>/dev/null && mv -f "${1}/owner.tmp" "${1}/owner" 2>/dev/null
}

field() { sed -n "s/^${1}=//p" "${2}" 2>/dev/null | head -1; }
owner_gone() {   # 0 when the lock has an owner file and both its pid (same start time) and its group are gone
  local o="${1}/owner" pid start pgid
  [[ -f "${o}" ]] || return 1
  pid="$(field pid "${o}")"; start="$(field start "${o}")"; pgid="$(field pgid "${o}")"
  [[ -n "${pid}" ]] || return 1
  if kill -0 "${pid}" 2>/dev/null && [[ "$(ps -o lstart= -p "${pid}" 2>/dev/null)" == "${start}" ]]; then return 1; fi
  group_alive "${pgid}" && return 1
  return 0
}

reclaim() {   # move a stale lock aside (rename is atomic), confirm it is the same one, then delete it
  local d="${1}" before
  owner_gone "${d}" || return 1
  before="$(cat "${d}/owner" 2>/dev/null)"
  mv "${d}" "${d}.stale.${$}" 2>/dev/null || return 1
  if [[ "$(cat "${d}.stale.${$}/owner" 2>/dev/null)" != "${before}" ]]; then mv "${d}.stale.${$}" "${d}" 2>/dev/null; return 1; fi
  echo "with-locks.sh: reclaimed stale lock $(basename "${d}") ($(grep -E '^(pid|cmd|at)=' "${d}.stale.${$}/owner" | tr '\n' ' '); its pid and its command are gone)" >&2
  rm -rf "${d}.stale.${$}"
}

try_all() {   # 0 when every lock was taken; otherwise release this round's locks and return 1
  local d
  for d in ${need[@]+"${need[@]}"}; do
    if mkdir "${d}" 2>/dev/null || { reclaim "${d}" && mkdir "${d}" 2>/dev/null; }; then
      mine+=("${d}")   # a signal before this line is only noted (the traps set sig)
      [[ -n "${GLOOP_LOCK_TEST_PAUSE:-}" ]] && { sleep "${GLOOP_LOCK_TEST_PAUSE}" & wait ${!}; }
      write_owner "${d}"
    else
      busy="${d}"; release; return 1
    fi
  done
  return 0
}

bail_if_signalled() { [[ -n "${sig}" ]] && { release; exit 130; }; return 0; }

start=$(date +%s); busy=""; said=""
until try_all; do
  bail_if_signalled
  if (( $(date +%s) - start >= WAIT )); then
    echo "with-locks.sh: $(basename "${busy}") is still held after ${WAIT} s; giving up (busy)" >&2
    exit 75
  fi
  if [[ "${said}" != "${busy}" ]]; then
    who="$(grep -E '^(pid|cmd|at)=' "${busy}/owner" 2>/dev/null | tr '\n' ' ')"
    echo "with-locks.sh: $(basename "${busy}") is held (${who:-no owner file, probably made by hand}); retrying every ${POLL} s for up to ${WAIT} s" >&2; said="${busy}"
  fi
  sleep "${POLL}" & wait ${!}   # wait is interrupted by a signal, so a full poll is not needed
  bail_if_signalled
done
bail_if_signalled

# Run: own process group, SIGINT/SIGQUIT back to default (a non-interactive bash `&` sets them to ignore).
export GLOOP_HELD_LOCKS="${GLOOP_HELD_LOCKS:+${GLOOP_HELD_LOCKS} }${need[*]+"${need[*]}"}"
perl -e '$SIG{INT}="DEFAULT"; $SIG{QUIT}="DEFAULT"; setpgrp(0,0); exec @ARGV or die "exec: $!\n"' -- "${@}" &
child=${!}
for d in ${mine[@]+"${mine[@]}"}; do write_owner "${d}" "${child}"; done
# The flag lives in a directory of its own that only this user can enter (mktemp -d makes it in one step, mode
# 0700). A file name made in a shared temporary directory and then removed could be replaced by a symlink before
# it is written. The guard removes the directory when it exits.
DONE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/gloop-locks-done.XXXXXX" 2>/dev/null)" || DONE_DIR=""
if [[ -z "${DONE_DIR}" || ! -d "${DONE_DIR}" || -L "${DONE_DIR}" ]]; then DONE_DIR="${LOCK_DIR}/.done.${$}.${RANDOM}"; ( umask 077; mkdir "${DONE_DIR}" ) || { kill -TERM -- "-${child}" 2>/dev/null; release; echo "with-locks.sh: could not make a private directory for the done flag" >&2; exit 2; }; fi
DONE_FLAG="${DONE_DIR}/done"
# Guard: fork, parent exits, setsid -> outside this process tree, so a signal sent to the tree does not reach it.
perl -e 'use POSIX (); exit 0 if fork; POSIX::setsid(); exec @ARGV or die' -- \
  bash "${SELF}" --guard "${$}" "${MY_START}" "${PPID}" "${child}" "${DONE_FLAG}" ${mine[@]+"${mine[@]}"} </dev/null >/dev/null 2>&1
finish() { release; : >"${DONE_FLAG}"; }   # normal cleanup leaves a flag so the guard does nothing
trap finish EXIT
# From here a signal also stops the command at once. Without this, a signal that lands just before `wait`
# is only noted and the wait would then last as long as the command does.
forward() { sig="${1}"; kill -TERM -- "-${child}" 2>/dev/null; }
trap 'forward TERM' TERM; trap 'forward INT' INT; trap 'forward HUP' HUP
[[ -n "${sig}" ]] && kill -TERM -- "-${child}" 2>/dev/null

stop_tree() { kill_tree "${child}" "$(ps -o pgid= -p ${$} | tr -d ' ')"; wait "${child}" 2>/dev/null; return 0; }

while :; do
  wait "${child}"; rc=${?}
  if [[ -n "${sig}" ]]; then
    echo "with-locks.sh: got ${sig}; stopping the whole process tree before releasing the locks" >&2
    stop_tree; release; exit 130
  fi
  kill -0 "${child}" 2>/dev/null || break
done
# The command ended; stop anything it left in the background (for example a test server it started).
group_alive "${child}" && kill_tree "${child}" "$(ps -o pgid= -p ${$} | tr -d ' ')"
exit ${rc}
