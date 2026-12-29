#!/bin/sh
# One-shot n8n setup, safe to run on every boot.
#
# 1. import:workflow overwrites the workflow with the same id, so re-running
#    it replaces the stored copy with the file from the repo. Import always
#    leaves the workflow unpublished.
# 2. publish:workflow publishes the current version. The n8n container starts
#    after this script exits and activates published workflows at startup.
#
# Docs: https://docs.n8n.io/hosting/cli-commands/
set -eu

WORKFLOW_FILE=/workflows/eventflow-enrich.json
WORKFLOW_ID=EvFlwEnrich00001

echo "n8n-init: importing ${WORKFLOW_FILE}"
n8n import:workflow --input="${WORKFLOW_FILE}"

echo "n8n-init: publishing workflow ${WORKFLOW_ID}"
n8n publish:workflow --id="${WORKFLOW_ID}"

echo "n8n-init: done"
