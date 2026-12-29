#!/usr/bin/env bash
# Sends a sample lead to the n8n workflow and prints the status code and body.
#
# Usage: scripts/n8n-smoke.sh [--wrong-secret] [--simulate-fail] [--replay-count N]
# Reads N8N_SHARED_SECRET and N8N_PORT from .env in the repo root.
set -euo pipefail

cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
. ./.env
set +a

secret="${N8N_SHARED_SECRET}"
simulate=""
replay_count=0
while [ $# -gt 0 ]; do
  case "$1" in
    --wrong-secret) secret="wrong-secret" ;;
    --simulate-fail) simulate='"_simulate": "fail_until_replay",' ;;
    --replay-count) replay_count="$2"; shift ;;
    *) echo "unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done

body=$(cat <<JSON
{
  "eventId": "5b0c6c1e-8c5e-4f53-9d6a-1d2b3c4d5e6f",
  "source": "demo",
  "eventType": "lead.created",
  "payload": {
    ${simulate}
    "name": "Ada Lovelace",
    "email": "ada@acme.io",
    "company": "Acme Analytics",
    "size": 120,
    "budget": "20000 USD",
    "message": "We would like pricing for 50 seats."
  },
  "attempt": 1,
  "replayCount": ${replay_count}
}
JSON
)

curl -s -w '\nHTTP %{http_code}\n' \
  -X POST "http://localhost:${N8N_PORT:-5678}/webhook/eventflow-enrich" \
  -H 'Content-Type: application/json' \
  -H "X-EventFlow-Secret: ${secret}" \
  --data-binary "${body}"
