#!/bin/sh
# One-shot n8n setup, safe to run on every boot. Runs before the n8n server
# starts, so the CLI and the server never write to SQLite at the same time.
#
# 1. import:credentials writes the LLM API key credential (fixed id, so it is
#    overwritten on every boot and follows LLM_API_KEY in .env). The JSON is
#    generated here from the environment into a private temp file and removed
#    on exit; the key is never in a tracked file. n8n encrypts the plain
#    `data` object with N8N_ENCRYPTION_KEY while importing. An empty
#    LLM_API_KEY still imports the credential (with an empty value) so the
#    workflow's reference resolves; the workflow skips the LLM branch because
#    the n8n container then gets LLM_ENABLED empty (docker-compose.yml).
# 2. import:workflow overwrites the workflow with the same id, so re-running
#    it replaces the stored copy with the file from the repo. Import always
#    leaves the workflow unpublished.
# 3. publish:workflow publishes the current version. The n8n container starts
#    after this script exits and activates published workflows at startup.
#
# Docs: https://docs.n8n.io/hosting/cli-commands/
set -eu

WORKFLOW_FILE=/workflows/eventflow-enrich.json
WORKFLOW_ID=EvFlwEnrich00001
LLM_CREDENTIAL_ID=EvFlwLlmKey00001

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
# n8n's import commands log errors but can still exit 0, so check the output.
output="$(n8n import:credentials --input="$CREDENTIALS_FILE" 2>&1)" || {
  echo "$output"
  exit 1
}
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
