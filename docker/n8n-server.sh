#!/bin/sh
# Entrypoint wrapper of the n8n server container.
#
# The server holds an exclusive flock on a lock file in the n8n data volume
# for as long as it runs. docker/n8n-init.sh takes the same lock before it
# writes to SQLite, so the n8n CLI and the n8n server never write to the
# database at the same time:
#
# - The lock is taken on file descriptor 9, which `exec` hands to n8n, so it
#   is held by the n8n process itself and released by the kernel when the
#   process exits, also after a crash or a SIGKILL. No stale lock files.
# - If n8n-init is importing right now, `flock 9` waits until it is done.
# - If compose re-runs n8n-init while this server runs (`docker compose up`
#   on a running stack, `docker compose start <service>`), n8n-init cannot get
#   the lock and exits without touching SQLite.
#
# tini stays PID 1 (see the entrypoint in docker-compose.yml), so signals
# reach n8n as before.
set -eu

LOCK_FILE=/home/node/.n8n/eventflow-n8n.lock

exec 9>>"$LOCK_FILE"
if ! flock -n 9; then
  echo "n8n-server: waiting for n8n-init to finish"
  flock 9
fi

# The image's own entrypoint script (custom certificates, then `exec n8n`).
exec /docker-entrypoint.sh "$@"
