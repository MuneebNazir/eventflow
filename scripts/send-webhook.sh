#!/usr/bin/env bash
# Signs a sample lead and POSTs it to the EventFlow ingestion endpoint.
# Prints the response body and the HTTP status.
#
# Usage: scripts/send-webhook.sh [--source demo|crm] [--key IDEMPOTENCY_KEY]
#                                [--bad-signature] [--simulate-fail]
#                                [--url BASE_URL]
#   --source         webhook source (default demo); the secret is read from
#                    WEBHOOK_SECRET_<SOURCE> in .env
#   --key            sends X-Idempotency-Key; without it the body (which holds
#                    a random nonce) is unique, so every call is a new event
#   --bad-signature  signs with a wrong secret (expect 401)
#   --simulate-fail  sets payload._simulate to fail_until_replay: n8n answers
#                    500 until the event is replayed (needs DEMO_MODE=true,
#                    otherwise the worker strips the flag)
#   --url            API base URL (default http://localhost:${API_PORT:-3001})
#
# Signature: X-Signature: sha256=HMAC-SHA256("{timestamp}.{rawBody}", secret),
# computed with openssl over the exact bytes curl sends.
set -euo pipefail

cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
. ./.env
set +a

source_name="demo"
idempotency_key=""
bad_signature=false
simulate=""
base_url="http://localhost:${API_PORT:-3001}"
while [ $# -gt 0 ]; do
  case "$1" in
    --source) source_name="$2"; shift ;;
    --key) idempotency_key="$2"; shift ;;
    --bad-signature) bad_signature=true ;;
    --simulate-fail) simulate='"_simulate":"fail_until_replay",' ;;
    --url) base_url="$2"; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done

secret_var="WEBHOOK_SECRET_$(printf '%s' "$source_name" | tr '[:lower:]' '[:upper:]')"
secret="${!secret_var:-}"
if [ -z "$secret" ]; then
  # Unknown source: sign with a placeholder so the API's 404 can be seen.
  secret="no-secret-for-${source_name}"
fi
if [ "$bad_signature" = true ]; then
  secret="wrong-${secret}"
fi

body_file="$(mktemp)"
trap 'rm -f "$body_file"' EXIT
nonce="$(openssl rand -hex 8)"
printf '{"type":"lead.created",%s"nonce":"%s","name":"Ada Lovelace","email":"ada@acme.io","company":"Acme Analytics","size":120,"budget":"20000 USD","message":"We would like pricing for 50 seats."}' \
  "$simulate" "$nonce" > "$body_file"

timestamp="$(date +%s)"
signature="$( { printf '%s.' "$timestamp"; cat "$body_file"; } \
  | openssl dgst -sha256 -hmac "$secret" | awk '{print $NF}')"

headers=(
  -H 'Content-Type: application/json'
  -H "X-Timestamp: ${timestamp}"
  -H "X-Signature: sha256=${signature}"
)
if [ -n "$idempotency_key" ]; then
  headers+=(-H "X-Idempotency-Key: ${idempotency_key}")
fi

curl -sS -w '\nHTTP %{http_code}\n' \
  -X POST "${base_url}/webhooks/${source_name}" \
  "${headers[@]}" \
  --data-binary "@${body_file}"
