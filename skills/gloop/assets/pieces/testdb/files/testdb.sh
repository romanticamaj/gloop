# gloop-engine testdb@0.1.0 — do not edit here; fix it in the gloop skill
# Disposable Postgres for migration and RLS tests, on the Docker context named in gloop.local.json.
#
#   bash tools/gloop/testdb.sh run       up -> migrate -> test -> down (the container is removed in a trap). The gate runs this.
#   bash tools/gloop/testdb.sh up        remove a leftover container of this project, start a fresh one, load the bootstrap SQL
#   bash tools/gloop/testdb.sh migrate   apply every migration not yet recorded, in version order
#   bash tools/gloop/testdb.sh test      run every SQL test file, each in a transaction that is rolled back
#   bash tools/gloop/testdb.sh psql      psql in the container; SQL comes from stdin
#   bash tools/gloop/testdb.sh applied   print the applied migration versions, one per line
#   bash tools/gloop/testdb.sh url       print a connection URL for tests that connect over TCP (needs testdbPort and dockerHost)
#   bash tools/gloop/testdb.sh status    read-only: the context, whether it is allowed, dockerHost, this project's test containers
#   bash tools/gloop/testdb.sh down      remove every test container of this project (by name and label)
#   bash tools/gloop/testdb.sh purge     down, then remove the test image from that Docker host, but only when this project's `up` pulled it
#
# It talks to the database only through `docker exec -i <container> psql`; it never takes a database URL, so it
# cannot be pointed at a hosted project. Before anything that starts, migrates, resets or queries, guard_target
# checks: the Docker endpoint is on the allow-list in gloop.local.json, the container name starts with
# "<slug>_testdb", and (once it exists) the container carries the labels this script sets.
# A missing Docker CLI, context or allow-list entry is an error (exit 1). Nothing here skips silently.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONFIG="${ROOT}/gloop.config.json"
# Machine facts live in the main checkout, so every worktree reads the same file.
MAIN="$(cd "${ROOT}" && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" && MAIN="$(dirname "${MAIN}")" || MAIN="${ROOT}"
LOCAL="${MAIN}/gloop.local.json"
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"

die() { echo "testdb: $*" >&2; exit 1; }
usage() { sed -n '4,14p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

# json_get <file> <dotted.key> [default] : prints a scalar, or an array one item per line.
json_get() {
  node -e '
    const [file, key, def] = process.argv.slice(1);
    let v;
    try { v = JSON.parse(require("fs").readFileSync(file, "utf8")); } catch { v = undefined; }
    for (const k of key.split(".")) v = v == null ? undefined : v[k];
    if (v == null) v = def ?? "";
    console.log(Array.isArray(v) ? v.join("\n") : String(v));
  ' "$1" "$2" "${3:-}"
}

CMD="${1:-}"
[ -n "${CMD}" ] || usage
shift
case "${CMD}" in
  run|up|migrate|test|psql|applied|url|status|down|purge) ;;
  *) echo "testdb: unknown command: ${CMD}" >&2; usage ;;
esac
[ "$#" -eq 0 ] || { echo "testdb: unknown argument: $1" >&2; exit 2; }

command -v node >/dev/null 2>&1 || die "node is not on PATH"
[ -f "${CONFIG}" ] || die "gloop.config.json not found at the project root (${ROOT})"

SLUG="$(json_get "${CONFIG}" slug)"
[ -n "${SLUG}" ] || die "gloop.config.json has no \"slug\""
IMAGE="$(json_get "${CONFIG}" testdb.image "postgres:17-alpine")"
DBUSER="$(json_get "${CONFIG}" testdb.user "postgres")"
# Role that loads the bootstrap SQL. The supabase/postgres image needs "supabase_admin" here; migrations and tests still run as testdb.user.
ADMINUSER="$(json_get "${CONFIG}" testdb.adminUser "${DBUSER}")"
MIGRATIONS="${ROOT}/$(json_get "${CONFIG}" testdb.migrationsDir "backend/supabase/migrations")"
TESTS="${ROOT}/$(json_get "${CONFIG}" testdb.testsDir "backend/supabase/tests")"
READY_SEC="$(json_get "${CONFIG}" testdb.readySec "120")"

[ -f "${LOCAL}" ] || die "gloop.local.json not found. It must name the Docker context for test containers: {\"dockerContext\": \"<context>\", \"testdbAllowEndpoints\": [\"<endpoint of that context>\"]}"
CTX="$(json_get "${LOCAL}" dockerContext)"
[ -n "${CTX}" ] || die "gloop.local.json has no \"dockerContext\". The test database needs a Docker context; without one this gate is red, not skipped."
HOST="$(json_get "${LOCAL}" dockerHost)"
PORT="$(json_get "${LOCAL}" testdbPort)"
ALLOWED="$(json_get "${LOCAL}" testdbAllowEndpoints)"

NAME="${SLUG}_testdb"
# Hosted database providers. A test target never looks like one of these, whatever the allow-list says.
NEVER='supabase\.(co|com|in|red)|pooler\.|amazonaws\.com|neon\.tech|fly\.dev|render\.com|azure\.com|gcp\.|cloud\.google'

dk() { docker --context "${CTX}" "$@"; }

# Which images this project's `up` pulled, one "<endpoint> <image>" per line, in the untracked state folder of
# the main checkout. `purge` removes an image only when its line is here: an image that was on the Docker host
# before belongs to whoever put it there, and other projects may use it.
PULLED="${MAIN}/.gloop/testdb/pulled-images"
pulled_here() { [ -f "${PULLED}" ] && grep -Fxq "${ENDPOINT} ${IMAGE}" "${PULLED}"; }
forget_pulled() {
  [ -f "${PULLED}" ] || return 0
  grep -Fxv "${ENDPOINT} ${IMAGE}" "${PULLED}" > "${PULLED}.tmp"; mv "${PULLED}.tmp" "${PULLED}"
}
# Sets PRESENT to the image id when the image is on the Docker host, to nothing when it is not; dies when it
# cannot ask (never a guess: a wrong "absent" would record a shared image as ours).
image_present() { PRESENT="$(dk images -q "${IMAGE}")" || die "cannot list images on context \"${CTX}\""; }

guard_target() {
  command -v docker >/dev/null 2>&1 || die "docker CLI is not on PATH"
  case "${NAME}" in
    *[!a-z0-9_-]*) die "container name \"${NAME}\" has characters outside a-z 0-9 _ - (check \"slug\")" ;;
  esac
  case "${NAME}" in
    "${SLUG}_testdb"*) ;;
    *) die "refusing: container name \"${NAME}\" does not start with \"${SLUG}_testdb\"" ;;
  esac
  ENDPOINT="$(docker context inspect "${CTX}" --format '{{.Endpoints.docker.Host}}' 2>/dev/null)" \
    || die "Docker context \"${CTX}\" (from gloop.local.json) does not exist on this machine. Create it or fix dockerContext."
  [ -n "${ENDPOINT}" ] || die "Docker context \"${CTX}\" has no endpoint"
  if printf '%s\n%s\n' "${ENDPOINT}" "${HOST}" | grep -Eq "${NEVER}"; then
    die "refusing: the Docker endpoint or dockerHost looks like a hosted database provider"
  fi
  [ -n "${ALLOWED}" ] || die "refusing: gloop.local.json has no testdbAllowEndpoints. Add the endpoint of context \"${CTX}\" (docker context inspect ${CTX}) to confirm it is a test host."
  printf '%s\n' "${ALLOWED}" | grep -Fxq "${ENDPOINT}" \
    || die "refusing: the endpoint of Docker context \"${CTX}\" is not in testdbAllowEndpoints of gloop.local.json"
}

# dockerHost is an address (DNS name or IP), not a URL and not an ssh alias: published ports are reached there.
# Prints the problem and returns 1; says nothing when the value is usable.
host_problem() {
  [ -n "${HOST}" ] || { echo "dockerHost is not set in gloop.local.json (the address where published ports of the Docker host are reachable)"; return 1; }
  case "${HOST}" in
    *://*|*/*|*@*|*:*|*[[:space:]]*) echo "dockerHost \"${HOST}\" must be a bare DNS name or IP address: no scheme, user, port or path"; return 1 ;;
  esac
  node -e 'require("dns").lookup(process.argv[1], (e) => process.exit(e ? 1 : 0))' "${HOST}" 2>/dev/null && return 0
  echo "dockerHost \"${HOST}\" does not resolve on this machine. For an ssh://<alias> Docker context use the hostname that \`ssh -G <alias>\` prints, not the alias"
  return 1
}

# The container must be one this script made: right labels, or we do not touch it.
guard_container() {
  local labels
  labels="$(dk inspect "${NAME}" --format '{{index .Config.Labels "gloop.testdb"}}/{{index .Config.Labels "gloop.project"}}' 2>/dev/null)" \
    || die "no test container \"${NAME}\" on context \"${CTX}\". Run: bash tools/gloop/testdb.sh up"
  [ "${labels}" = "1/${SLUG}" ] || die "refusing: container \"${NAME}\" does not carry the gloop test labels (found \"${labels}\")"
}

# psql inside the container. The password stays in the container's environment and never appears on a command line here.
pq_as() {
  local user="$1"; shift
  dk exec -i "${NAME}" sh -c 'PGPASSWORD="${POSTGRES_PASSWORD}" exec psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$0" -d postgres "$@"' "${user}" "$@"
}
pq() { pq_as "${DBUSER}" "$@"; }

sweep() {
  local ids
  ids="$(dk ps -aq --filter "name=^${SLUG}_testdb" --filter "label=gloop.testdb=1" --filter "label=gloop.project=${SLUG}")" || die "cannot list containers on context \"${CTX}\""
  [ -z "${ids}" ] && return 0
  # shellcheck disable=SC2086
  dk rm -f -v ${ids} >/dev/null || die "could not remove test containers"
  echo "testdb: removed $(printf '%s\n' "${ids}" | wc -l | tr -d ' ') container(s)"
}

do_up() {
  local t0 pw publish i
  t0="$(date +%s)"
  sweep
  pw="$(node -e 'console.log(require("crypto").randomBytes(18).toString("hex"))')"
  publish=""
  [ -n "${PORT}" ] && publish="-p ${PORT}:5432"
  image_present
  if [ -z "${PRESENT}" ]; then
    dk pull "${IMAGE}" >/dev/null || die "docker pull failed (image ${IMAGE}). A pull that hits a rate limit can be retried."
    mkdir -p "$(dirname "${PULLED}")"
    pulled_here || echo "${ENDPOINT} ${IMAGE}" >> "${PULLED}"
    echo "testdb: pulled ${IMAGE} to context ${CTX} (recorded: purge will remove it)"
  fi
  # shellcheck disable=SC2086
  dk run -d --name "${NAME}" \
    --label gloop.testdb=1 --label "gloop.project=${SLUG}" \
    -e POSTGRES_PASSWORD="${pw}" ${publish} \
    --tmpfs /var/lib/postgresql/data \
    "${IMAGE}" >/dev/null || die "docker run failed (image ${IMAGE}). A pull that hits a rate limit can be retried."
  i=0
  # TCP check on purpose: during image init a temporary server listens on the unix socket only.
  until dk exec "${NAME}" pg_isready -q -h 127.0.0.1 -U "${DBUSER}" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "${i}" -ge "${READY_SEC}" ]; then
      dk logs --tail 20 "${NAME}" >&2
      sweep
      die "database not ready after ${READY_SEC} tries"
    fi
    sleep 1
  done
  if ! pq_as "${ADMINUSER}" -f - < "${SELF_DIR}/testdb-bootstrap.sql" >/dev/null; then sweep; die "bootstrap SQL failed"; fi
  echo "testdb: up ${NAME} (${IMAGE}) in $(( $(date +%s) - t0 ))s"
}

do_migrate() {
  local t0 applied f base version name n
  t0="$(date +%s)"
  [ -d "${MIGRATIONS}" ] || die "migrations directory not found: ${MIGRATIONS}"
  applied="$(pq -A -t -c 'select version from supabase_migrations.schema_migrations order by 1')" || die "cannot read applied versions"
  n=0
  for f in "${MIGRATIONS}"/*.sql; do
    [ -f "${f}" ] || continue
    base="$(basename "${f}")"
    version="${base%%_*}"
    name="${base#*_}"; name="${name%.sql}"
    case "${version}" in
      [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
      *) die "migration file name must start with a 14-digit version: ${base}" ;;
    esac
    if printf '%s\n' "${applied}" | grep -Fxq "${version}"; then continue; fi
    # One transaction per file, like the hosted migration runner; the version row is part of it.
    if ! { echo "begin;"; cat "${f}"; echo; echo "insert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${name}'); commit;"; } | pq -f - >/dev/null; then
      die "migration failed: ${base}"
    fi
    echo "testdb: applied ${base}"
    n=$((n + 1))
  done
  echo "testdb: migrate done, ${n} applied in $(( $(date +%s) - t0 ))s"
}

do_test() {
  local t0 f base n bad out
  t0="$(date +%s)"
  n=0; bad=0
  for f in "${TESTS}"/*.sql; do
    [ -f "${f}" ] || continue
    base="$(basename "${f}")"
    n=$((n + 1))
    if out="$( { echo "begin;"; cat "${f}"; echo; echo "rollback;"; } | pq -o /dev/null -f - 2>&1 )"; then
      printf '%s\n' "${out}" | sed -n 's/^psql:[^ ]* NOTICE:  \(ok .*\)$/  \1/p'
      echo "ok      ${base}"
    else
      printf '%s\n' "${out}" | sed -n 's/^psql:[^ ]* NOTICE:  \(ok .*\)$/  \1/p'
      printf '%s\n' "${out}" | grep -v ' NOTICE: ' | sed 's/^/  /'
      echo "not ok  ${base}"
      bad=$((bad + 1))
    fi
  done
  # Zero test files is a failure: an empty run must not read as green.
  [ "${n}" -gt 0 ] || die "no SQL test files in ${TESTS}"
  echo "testdb: ${n} test file(s), ${bad} failed, $(( $(date +%s) - t0 ))s"
  [ "${bad}" -eq 0 ]
}

case "${CMD}" in
  status)
    guard_target
    echo "testdb: context ${CTX} is on the allow-list"
    rc=0
    if [ -z "${HOST}" ] && [ -z "${PORT}" ]; then echo "testdb: dockerHost and testdbPort are not set (only needed for tests that connect over TCP)"
    elif problem="$(host_problem)"; then echo "testdb: dockerHost ${HOST} resolves${PORT:+; published port ${PORT}}"
    else echo "testdb: ${problem}" >&2; rc=1; fi
    rows="$(dk ps -a --filter "name=^${SLUG}_testdb" --format '{{.Names}}\t{{.Image}}\t{{.Status}}')" || die "cannot list containers on context \"${CTX}\""
    if [ -n "${rows}" ]; then printf '%s\n' "${rows}"; else echo "testdb: no test container of this project exists"; fi
    exit "${rc}"
    ;;
  purge)
    guard_target
    sweep
    image_present
    if [ -z "${PRESENT}" ]; then
      forget_pulled
      echo "testdb: image ${IMAGE} is not on context ${CTX}"
    elif pulled_here; then
      dk rmi "${IMAGE}" >/dev/null || die "could not remove image ${IMAGE} (a container of another project may be using it; it was left alone)"
      forget_pulled
      echo "testdb: removed image ${IMAGE} from context ${CTX} (this project pulled it)"
    else
      echo "testdb: image ${IMAGE} kept: this project did not pull it to context ${CTX}, so it was there before and other projects may use it"
    fi
    ;;
  down)
    guard_target
    sweep
    ;;
  up)
    guard_target
    do_up
    ;;
  migrate)
    guard_target; guard_container
    do_migrate
    ;;
  test)
    guard_target; guard_container
    do_test
    ;;
  psql)
    guard_target; guard_container
    pq -f -
    ;;
  applied)
    guard_target; guard_container
    pq -A -t -c 'select version from supabase_migrations.schema_migrations order by 1'
    ;;
  url)
    guard_target; guard_container
    [ -n "${PORT}" ] || die "gloop.local.json has no \"testdbPort\"; the container publishes no port"
    problem="$(host_problem)" || die "${problem}"
    pw="$(dk exec "${NAME}" printenv POSTGRES_PASSWORD)" || die "cannot read the container environment"
    echo "postgresql://${DBUSER}:${pw}@${HOST}:${PORT}/postgres"
    ;;
  run)
    guard_target
    trap 'sweep' EXIT
    trap 'exit 143' INT TERM
    do_up
    guard_container
    do_migrate
    do_test
    ;;
esac
