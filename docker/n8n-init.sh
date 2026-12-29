#!/bin/sh
# One-shot n8n setup, safe to run on every boot. It writes to SQLite only
# while the n8n server is not running:
#
# 0. It takes an exclusive flock on the lock file in the n8n data volume. The
#    n8n server holds the same lock for as long as it runs
#    (docker/n8n-server.sh), and waits for it while this script imports. If
#    the lock is taken, the server is running: compose re-ran this one-shot
#    next to a live n8n (`docker compose up` on a running stack, or
#    `docker compose start <service>`), so the script exits 0 without writing
#    anything. The workflow and the credential stay as the last import left
#    them, and the workflow stays published.
#
# 1. On a new n8n database (first boot, or after `docker compose down -v`),
#    n8n 3.x has no active data encryption key yet: only the server commands
#    (`n8n start`, webhook, worker) seed it, and import:credentials then fails
#    with "No active encryption key found". In that case this script starts
#    the n8n server once inside this container (port 5678 is not published
#    here), waits until it is ready, which means the key is seeded, stops it,
#    and imports again. The real n8n container is still waiting for the lock.
#    Source: dist/commands/base-command.js and
#    dist/encryption/encryption-bootstrap.service.js in n8nio/n8n:3.7.6.
# 2. import:credentials writes the LLM API key credential (fixed id, so it is
#    overwritten on every boot and follows LLM_API_KEY in .env). The JSON is
#    generated here from the environment into a private temp file and removed
#    on exit; the key is never in a tracked file. n8n encrypts the plain
#    `data` object with N8N_ENCRYPTION_KEY while importing. An empty
#    LLM_API_KEY still imports the credential (with an empty value) so the
#    workflow's reference resolves; the workflow skips the LLM branch because
#    the n8n container then gets LLM_ENABLED empty (docker-compose.yml).
# 3. import:workflow overwrites the workflow with the same id, so re-running
#    it replaces the stored copy with the file from the repo. Import always
#    leaves the workflow unpublished.
# 4. publish:workflow publishes the current version. The n8n container starts
#    after this script exits and activates published workflows at startup.
#
# Docs: https://docs.n8n.io/hosting/cli-commands/
set -eu

LOCK_FILE=/home/node/.n8n/eventflow-n8n.lock
WORKFLOW_FILE=/workflows/eventflow-enrich.json
WORKFLOW_ID=EvFlwEnrich00001
LLM_CREDENTIAL_ID=EvFlwLlmKey00001

exec 9>>"$LOCK_FILE"
if ! flock -n 9; then
  echo "n8n-init: the n8n server is running, skipping the import (nothing written)"
  exit 0
fi
echo "n8n-init: lock taken, the n8n server is not running"

umask 077
CREDENTIALS_FILE="$(mktemp /tmp/eventflow-credentials.XXXXXX)"
trap 'rm -f "$CREDENTIALS_FILE"' EXIT INT TERM

# node builds the JSON so the key is escaped correctly whatever it contains.
LLM_CREDENTIAL_ID="$LLM_CREDENTIAL_ID" node -e '
const key = process.env.LLM_API_KEY ?? "";
const credentials = [{
  id: process.env.LLM_CREDENTIAL_ID,
  name: "EventFlow LLM API key",
  type: "httpHeaderAuth",
  data: { name: "Authorization", value: key === "" ? "" : `Bearer ${key}` },
}];
process.stdout.write(JSON.stringify(credentials));
' > "$CREDENTIALS_FILE"

if [ -n "${LLM_API_KEY:-}" ]; then
  echo "n8n-init: importing credential ${LLM_CREDENTIAL_ID} (LLM_API_KEY is set)"
else
  echo "n8n-init: importing credential ${LLM_CREDENTIAL_ID} (LLM_API_KEY is empty, rules only)"
fi
# Starts the n8n server in this container until it is ready, then stops it.
# The server seeds the data encryption key at startup (step 1 above).
seed_encryption_key() {
  echo "n8n-init: new database without an encryption key, starting n8n once to seed it"
  seed_log="$(mktemp /tmp/n8n-seed.XXXXXX)"
  n8n start > "$seed_log" 2>&1 &
  seed_pid=$!
  waited=0
  until wget -q -O /dev/null http://127.0.0.1:5678/healthz/readiness 2>/dev/null; do
    if ! kill -0 "$seed_pid" 2>/dev/null || [ "$waited" -ge 180 ]; then
      cat "$seed_log"
      echo "n8n-init: n8n did not become ready to seed the encryption key" >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  kill -TERM "$seed_pid"
  wait "$seed_pid" || true
  rm -f "$seed_log"
  echo "n8n-init: encryption key seeded (n8n was ready after ${waited} s), server stopped"
}

# n8n's import commands log some errors but still exit 0, so the output is
# checked below whatever the exit status.
import_credentials() {
  output="$(n8n import:credentials --input="$CREDENTIALS_FILE" 2>&1)" || true
}
import_credentials
case "$output" in
  *"No active encryption key found"*)
    seed_encryption_key
    import_credentials
    ;;
esac
echo "$output"
rm -f "$CREDENTIALS_FILE"
case "$output" in
  *"Successfully imported 1 credential"*) ;;
  *) echo "n8n-init: credential import failed" >&2; exit 1 ;;
esac

echo "n8n-init: importing ${WORKFLOW_FILE}"
n8n import:workflow --input="${WORKFLOW_FILE}"

echo "n8n-init: publishing workflow ${WORKFLOW_ID}"
n8n publish:workflow --id="${WORKFLOW_ID}"

echo "n8n-init: done"
