#!/bin/bash
# Post-deployment smoke test for a live Databus. Thin wrapper around deployment/smoke-test/run.ts (Node 22.18+ or 24).
#
# Usage: SMOKE_TEST_USERNAME=<user> SMOKE_TEST_PASSWORD=<password> ./smoke-test.sh <databus-url> [count-wait-seconds]
#   e.g. SMOKE_TEST_USERNAME=databus-smoke-test SMOKE_TEST_PASSWORD=... ./smoke-test.sh https://databus.dev.dbpedia.link
#
# All settings and the report are described in deployment/smoke-test/README.md.
# Any SMOKE_TEST_* variable already set in the environment is kept.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ $# -lt 1 ]; then
  echo "Usage: SMOKE_TEST_USERNAME=<user> SMOKE_TEST_PASSWORD=<password> $0 <databus-url> [count-wait-seconds]"
  exit 2
fi

export SMOKE_TEST_BASE_URL="$1"
shift

# The old second argument, a designated test file URI, is no longer used: every run counts a download
# of a file it publishes itself.
if [ $# -gt 0 ] && [[ "$1" =~ ^https?:// ]]; then
  echo "Warning: the <test-file-uri> argument is deprecated and ignored; each run uses its own test file." >&2
  shift
fi

if [ $# -gt 0 ]; then
  export SMOKE_TEST_COUNT_WAIT="$1"
  shift
fi

exec node "$SCRIPT_DIR/smoke-test/run.ts" "$@"
