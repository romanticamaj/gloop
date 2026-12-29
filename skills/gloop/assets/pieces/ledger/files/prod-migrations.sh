# gloop-engine ledger@0.1.0 — do not edit here; fix it in the gloop skill
# Production migrations through the Supabase CLI, without a database password and without linking the repo.
#
#   bash tools/gloop/prod-migrations.sh list              read-only: applied versions in production, compared
#                                                            with the repo's files and the ledger; exit 1 when they differ
#   bash tools/gloop/prod-migrations.sh apply <version>   apply one migration and record its version, in one transaction.
#     Only through the consent gate; the script checks this itself and exits 3 otherwise:
#     node tools/gloop/go.mjs --go "<owner's words>" --what "apply migration <version>" -- bash tools/gloop/prod-migrations.sh apply <version>
#
# The CLI reaches the database through the management API (`supabase db query --linked`), signed in by the owner.
# The link lives in a directory OUTSIDE this repo, named by "supabaseLinkDir" in gloop.local.json; the owner
# creates it once (`supabase link --project-ref <ref> --workdir <dir>`). A link directory inside the repo is refused.
# apply refuses: a run that go.mjs did not start for exactly this command (core's verify-go.mjs); a migration
# file that is untracked, edited since its commit, or not the file on the pushed integration branch (what runs
# in production is what was reviewed and pushed); a file name outside <14 digits>_<a-z0-9_>.sql; a version
# already applied, a version older than one already applied, and skipping an earlier unapplied file.
# It does not handle statements that cannot run inside a transaction (create index concurrently).
# Exit: 0 done or already applied · 1 refused or failed · 2 usage · 3 apply not started by go.mjs.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
die() { echo "prod-migrations: $*" >&2; exit 1; }
json_get() {
  node -e '
    const [file, key, def] = process.argv.slice(1);
    let v; try { v = JSON.parse(require("fs").readFileSync(file, "utf8")); } catch { v = undefined; }
    for (const k of key.split(".")) v = v == null ? undefined : v[k];
    if (v == null) v = def ?? "";
    console.log(typeof v === "object" ? Object.keys(v).join("\n") : String(v));
  ' "$1" "$2" "${3:-}"
}

CMD="${1:-}"
VERSION="${2:-}"
case "${CMD}" in
  list) [ "$#" -eq 1 ] || { echo "prod-migrations: list takes no argument" >&2; exit 2; } ;;
  apply)
    [ "$#" -eq 2 ] || { echo "prod-migrations: apply takes exactly one version" >&2; exit 2; }
    case "${VERSION}" in
      [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
      *) echo "prod-migrations: not a 14-digit version: ${VERSION}" >&2; exit 2 ;;
    esac ;;
  *) echo "usage: bash tools/gloop/prod-migrations.sh list | apply <version>" >&2; exit 2 ;;
esac
# Consent first: before anything is read from the machine, and before any `cd`.
if [ "${CMD}" = "apply" ]; then
  node "$(dirname "${0}")/verify-go.mjs" "$(basename "${0}")" "${@}" || exit 3
fi

MAIN="$(cd "${ROOT}" && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" && MAIN="$(dirname "${MAIN}")" || MAIN="${ROOT}"
MIG_DIR="${ROOT}/$(json_get "${ROOT}/gloop.config.json" backend.migrationsDir "backend/supabase/migrations")"
LINK="$(json_get "${MAIN}/gloop.local.json" supabaseLinkDir)"
[ -n "${LINK}" ] || die "gloop.local.json has no \"supabaseLinkDir\" (a directory outside the repo that the owner linked to the project)"
[ -d "${LINK}" ] || die "supabaseLinkDir does not exist: the owner creates and links it once"
LINK="$(cd "${LINK}" && pwd -P)"
case "${LINK}/" in
  "$(cd "${ROOT}" && pwd -P)/"*|"$(cd "${MAIN}" && pwd -P)/"*) die "supabaseLinkDir is inside the repo. The repo is never linked to a hosted project; use a directory outside it." ;;
esac
command -v supabase >/dev/null 2>&1 || die "the supabase CLI is not on PATH"

remote_versions() {
  local out
  out="$(supabase db query --linked --workdir "${LINK}" -o csv "select version from supabase_migrations.schema_migrations order by version")" \
    || die "cannot read applied versions (not signed in, or the link directory is not linked)"
  printf '%s\n' "${out}" | grep -Eo '^"?[0-9]{14}"?$' | tr -d '"'
  return 0
}
local_versions() {
  local f base
  for f in "${MIG_DIR}"/*.sql; do
    [ -f "${f}" ] || continue
    base="$(basename "${f}")"
    echo "${base%%_*}"
  done
}

REMOTE="$(remote_versions)" || exit 1
LOCALV="$(local_versions)"

if [ "${CMD}" = "list" ]; then
  RECORDED="$(json_get "${ROOT}/ops/backend-deployed.json" migration)"
  FAIL=0
  for v in $(printf '%s\n%s\n%s\n' "${REMOTE}" "${LOCALV}" "${RECORDED}" | grep -E '^[0-9]{14}$' | sort -u); do
    r="-"; l="-"; g="-"
    printf '%s\n' "${REMOTE}" | grep -Fxq "${v}" && r="applied"
    printf '%s\n' "${LOCALV}" | grep -Fxq "${v}" && l="file"
    printf '%s\n' "${RECORDED}" | grep -Fxq "${v}" && g="recorded"
    state="same"
    if [ "${r}" = "-" ] || [ "${l}" = "-" ] || [ "${g}" = "-" ]; then state="DIFF"; FAIL=1; fi
    echo "  ${state}  ${v}  production:${r}  repo:${l}  ledger:${g}"
  done
  if [ "${FAIL}" -eq 0 ]; then echo "prod-migrations: production, repo and ledger agree"; else echo "prod-migrations: production, repo and ledger differ"; fi
  exit "${FAIL}"
fi

FILE=""
for f in "${MIG_DIR}/${VERSION}"_*.sql; do [ -f "${f}" ] && FILE="${f}"; done
[ -n "${FILE}" ] || die "no migration file for version ${VERSION}"
NAME="$(basename "${FILE}")"; NAME="${NAME#*_}"; NAME="${NAME%.sql}"
# The name goes into an SQL statement below: only the characters a migration name is made of.
case "${NAME}" in
  ""|*[!a-z0-9_]*) die "refusing: the migration file name must be <version>_<lower-case letters, digits, underscores>.sql, got $(basename "${FILE}")" ;;
esac
# What is applied is what was reviewed: tracked, unchanged since its commit, and the same file as on the pushed
# integration branch.
REL="${FILE#"${ROOT}"/}"
REMOTE_NAME="$(json_get "${ROOT}/gloop.config.json" release.remote origin)"
INTEGRATION="$(json_get "${ROOT}/gloop.config.json" branches.integration dev)"
git -C "${ROOT}" ls-files --error-unmatch -- "${REL}" >/dev/null 2>&1 || die "refusing: ${REL} is not tracked by git. Commit it, land it on ${INTEGRATION} and push first."
git -C "${ROOT}" diff --quiet HEAD -- "${REL}" 2>/dev/null || die "refusing: ${REL} differs from its committed version. What is applied must be what was committed."
PUSHED="$(git -C "${ROOT}" rev-parse --verify -q "refs/remotes/${REMOTE_NAME}/${INTEGRATION}:${REL}" 2>/dev/null)" \
  || die "refusing: ${REL} is not on ${REMOTE_NAME}/${INTEGRATION}. Land it on ${INTEGRATION}, push, then git fetch."
[ "${PUSHED}" = "$(git -C "${ROOT}" hash-object -- "${FILE}")" ] || die "refusing: ${REL} is not the same file as on ${REMOTE_NAME}/${INTEGRATION}. Production gets the pushed file, not a local variant."
if printf '%s\n' "${REMOTE}" | grep -Fxq "${VERSION}"; then
  echo "prod-migrations: ${VERSION} is already applied; nothing done. Record it: node tools/gloop/ledger.mjs --write migration:${VERSION}"
  exit 0
fi
LAST="$(printf '%s\n' "${REMOTE}" | sort | tail -1)"
if [ -n "${LAST}" ] && [ "${VERSION}" \< "${LAST}" ]; then die "refusing: ${VERSION} sorts before ${LAST}, which is already applied. Rename the file to a later version."; fi
for v in ${LOCALV}; do
  if [ "${v}" \< "${VERSION}" ] && ! printf '%s\n' "${REMOTE}" | grep -Fxq "${v}"; then die "refusing: ${v} comes first and is not applied yet"; fi
done

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
{
  echo "begin;"
  cat "${FILE}"
  echo
  echo "insert into supabase_migrations.schema_migrations (version, name) values ('${VERSION}', '${NAME}');"
  echo "commit;"
} > "${TMP}/apply.sql"
echo "prod-migrations: applying $(basename "${FILE}")"
supabase db query --linked --workdir "${LINK}" -f "${TMP}/apply.sql" >/dev/null || die "apply failed; the transaction was rolled back, production is unchanged"
remote_versions | grep -Fxq "${VERSION}" || die "the apply command succeeded but ${VERSION} is not in the applied list; check production before doing anything else"
echo "prod-migrations: ${VERSION} applied and recorded in production."
echo "next: node tools/gloop/ledger.mjs --write migration:${VERSION}   (then commit ops/backend-deployed.json)"
