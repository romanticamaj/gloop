#!/usr/bin/env bash
# Runs every gloop self-test: piece validation, the installer's tests, the integration test (every piece
# installed together, in the documented order) and each piece's tests.
# No network, no devices. Usage: bash test.sh
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
skill="${here}/skills/gloop"
fail=0
node "${skill}/scripts/gloop.mjs" validate || fail=1
run() {
  local name="$1"; shift
  if node --test "$@" >"${TMPDIR:-/tmp}/gloop-test-${name}.log" 2>&1; then
    echo "ok   ${name}: $(grep -E '^# pass' "${TMPDIR:-/tmp}/gloop-test-${name}.log")"
  else
    echo "FAIL ${name} (log: ${TMPDIR:-/tmp}/gloop-test-${name}.log)"
    grep -E '^not ok|^# (pass|fail)' "${TMPDIR:-/tmp}/gloop-test-${name}.log" | head -20
    fail=1
  fi
}
run repository "${here}/tests/repo.test.mjs"
run installer "${skill}/scripts/gloop.test.mjs"
run integration "${skill}/scripts/integration.test.mjs"
for dir in "${skill}"/assets/pieces/*/; do
  name="$(basename "${dir}")"
  ls "${dir}"test/*.test.mjs >/dev/null 2>&1 || { echo "FAIL ${name}: no tests"; fail=1; continue; }
  run "${name}" "${dir}"test/*.test.mjs
done
exit "${fail}"
