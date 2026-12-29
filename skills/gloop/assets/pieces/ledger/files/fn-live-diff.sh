# gloop-engine ledger@0.1.0 — do not edit here; fix it in the gloop skill
# Is each deployed Edge Function the same as the repo? Downloads the live source and compares file by file.
# This catches "deployed by hand and never recorded", which the ledger cannot see. Read-only.
#
#   bash tools/gloop/fn-live-diff.sh             every function recorded in ops/backend-deployed.json,
#                                                   except those the ledger reports as changed and not yet deployed
#   bash tools/gloop/fn-live-diff.sh <name>…     exactly these functions
#   bash tools/gloop/fn-live-diff.sh --list      print the functions the default run would compare; no network
#
# Needs the supabase CLI, signed in by the owner, and the project ref in SUPABASE_PROJECT_REF or in
# gloop.local.json ("supabaseProjectRef"). A missing CLI, ref or sign-in is exit 1, not a skip.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
die() { echo "fn-live-diff: $*" >&2; exit 1; }
json_get() {
  node -e '
    const [file, key, def] = process.argv.slice(1);
    let v; try { v = JSON.parse(require("fs").readFileSync(file, "utf8")); } catch { v = undefined; }
    for (const k of key.split(".")) v = v == null ? undefined : v[k];
    if (v == null) v = def ?? "";
    console.log(typeof v === "object" ? Object.keys(v).join("\n") : String(v));
  ' "$1" "$2" "${3:-}"
}

LIST=0; DEFAULT=1; FNS=""
for a in "$@"; do
  case "${a}" in
    --list) LIST=1 ;;
    -*) echo "fn-live-diff: unknown argument: ${a}" >&2; exit 2 ;;
    *[!A-Za-z0-9_-]*) echo "fn-live-diff: not a function name: ${a}" >&2; exit 2 ;;
    *) DEFAULT=0; FNS="${FNS}${a}
" ;;
  esac
done

FN_DIR="${ROOT}/$(json_get "${ROOT}/gloop.config.json" backend.functionsDir "backend/supabase/functions")"
if [ "${DEFAULT}" -eq 1 ]; then
  RECORDED="$(json_get "${ROOT}/ops/backend-deployed.json" fn)"
  [ -n "${RECORDED}" ] || die "ops/backend-deployed.json records no function; nothing to compare"
  PENDING="$(node "${ROOT}/tools/gloop/ledger.mjs" --pending)" || die "ledger.mjs --pending failed"
  for fn in ${RECORDED}; do
    if printf '%s\n' "${PENDING}" | grep -Fxq "fn:${fn}"; then
      [ "${LIST}" -eq 1 ] || echo "  later ${fn}: changed in the repo and not deployed yet; the ledger check reports it"
    else
      FNS="${FNS}${fn}
"
    fi
  done
fi
if [ "${LIST}" -eq 1 ]; then printf '%s' "${FNS}"; exit 0; fi
[ -n "${FNS}" ] || { echo "fn-live-diff: nothing to compare"; exit 0; }

MAIN="$(cd "${ROOT}" && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" && MAIN="$(dirname "${MAIN}")" || MAIN="${ROOT}"
REF="${SUPABASE_PROJECT_REF:-$(json_get "${MAIN}/gloop.local.json" supabaseProjectRef)}"
[ -n "${REF}" ] || die "no project ref: set SUPABASE_PROJECT_REF or \"supabaseProjectRef\" in gloop.local.json"
command -v supabase >/dev/null 2>&1 || die "the supabase CLI is not on PATH"

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
FAIL=0
for fn in ${FNS}; do
  # One directory per function: a shared one leaves the previous function's _shared files behind and they get compared again.
  W="${TMP}/${fn}"
  mkdir -p "${W}/supabase"
  if ! supabase functions download "${fn}" --project-ref "${REF}" --use-api --workdir "${W}" >"${W}/download.log" 2>&1; then
    echo "  fail  ${fn}: download failed (not signed in, wrong ref, or the function is not deployed)"
    FAIL=1
    continue
  fi
  n=0
  PREFIX="${W}/supabase/functions/"
  while IFS= read -r f; do
    rel="${f#${PREFIX}}"
    if [ ! -f "${FN_DIR}/${rel}" ]; then echo "  diff  ${fn}: live has ${rel}, the repo does not"; FAIL=1; continue; fi
    if diff -q "${f}" "${FN_DIR}/${rel}" >/dev/null; then n=$((n + 1)); else echo "  diff  ${fn}: ${rel} differs from the repo"; FAIL=1; fi
  done < <(find "${W}/supabase/functions" -type f 2>/dev/null | sort)
  [ "${n}" -gt 0 ] || { echo "  fail  ${fn}: the download contained no file that matches the repo"; FAIL=1; }
  echo "  same  ${fn}: ${n} file(s) equal to the repo"
done
if [ "${FAIL}" -eq 0 ]; then echo "fn-live-diff: deployed functions equal the repo"; else echo "fn-live-diff: deployed functions differ from the repo"; fi
exit "${FAIL}"
