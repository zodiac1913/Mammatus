#!/bin/bash
set -e

echo "🌩️  Mammatus Cloud starting..."

mkdir -p /data
source /mammatus-init-jwt-secret.sh
initialize_jwt_secret /data

# ============================================================
# PostgreSQL
# ============================================================
PG_DATA="/var/lib/postgresql/data"
mkdir -p "$PG_DATA" /run/postgresql
chown -R postgres:postgres /var/lib/postgresql
chown postgres:postgres /run/postgresql
touch /var/log/postgresql.log
chown postgres:postgres /var/log/postgresql.log

if [ ! -f "$PG_DATA/PG_VERSION" ]; then
    echo "Initializing PostgreSQL..."
    sudo -u postgres /usr/lib/postgresql/*/bin/initdb -D "$PG_DATA"
    echo "listen_addresses = '127.0.0.1'" >> "$PG_DATA/postgresql.conf"
    echo "port = 5432" >> "$PG_DATA/postgresql.conf"
    cat > "$PG_DATA/pg_hba.conf" << 'PGHBA'
local   all   all                 trust
host    all   all   127.0.0.1/32  trust
host    all   all   ::1/128       trust
PGHBA
    chown -R postgres:postgres "$PG_DATA"
fi

echo "Starting PostgreSQL..."
echo "  data dir version: $(cat "$PG_DATA/PG_VERSION" 2>/dev/null)  installed: $(ls /usr/lib/postgresql)"
# This container is the only thing that uses this data volume, so a leftover
# postmaster.pid is always stale (left by a crash/kill). Remove it, otherwise
# Postgres refuses to start with "another server might be running".
rm -f "$PG_DATA/postmaster.pid"
if ! sudo -u postgres /usr/lib/postgresql/*/bin/pg_ctl -D "$PG_DATA" -l /var/log/postgresql.log start -w -t 30; then
  echo "❌ PostgreSQL failed to start. Log:"
  tail -n 40 /var/log/postgresql.log
  exit 1
fi
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='mammatus'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE USER mammatus WITH PASSWORD 'mammatus' CREATEDB;"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='mammatus'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE DATABASE mammatus OWNER mammatus;"
echo "✅ PostgreSQL ready"

# ============================================================
# Clean shutdown
# This script is PID 1, so `docker stop` sends SIGTERM here, not to the
# services. Without this, Docker SIGKILLs everything after the grace period
# and Postgres never shuts down cleanly (stale postmaster.pid, crash recovery).
# ============================================================
shutdown() {
  trap - TERM INT
  echo "🛑 Stopping Mammatus..."
  for pid in ${BUN_PID:-} ${COOL_PID:-}; do kill -TERM "$pid" 2>/dev/null || true; done
  for pid in ${BUN_PID:-} ${COOL_PID:-}; do wait "$pid" 2>/dev/null || true; done
  sudo -u postgres /usr/lib/postgresql/*/bin/pg_ctl -D "$PG_DATA" stop -m fast -w -t 20 || true
  echo "✅ Stopped cleanly"
  exit 0
}
trap shutdown TERM INT

# ============================================================
# Collabora — use THEIR entrypoint with THEIR env vars
# ============================================================
echo "Starting Collabora..."

# These are the env vars the Collabora Docker image respects:
if [ -n "${COLLABORA_WOPI_HOST:-}" ]; then
  export aliasgroup1="$COLLABORA_WOPI_HOST"
else
  unset aliasgroup1
  echo "COLLABORA_WOPI_HOST is not set; Collabora will accept its first WOPI host."
fi
export extra_params="--o:ssl.enable=false --o:ssl.termination=true --o:net.proto=IPv4 --o:logging.level=warning"
export DONT_GEN_SSL_CERT="true"

# Their entrypoint handles everything: permissions, config, coolwsd
# Ensure cool owns its dirs first
chown -R cool:cool /opt/cool /etc/coolwsd
mkdir -p /var/log/coolwsd && chown cool:cool /var/log/coolwsd

env -u JWT_SECRET sudo -E -u cool /start-collabora-online.sh &
COOL_PID=$!

# Wait for it
for i in $(seq 1 60); do
  if curl -s http://localhost:9980/hosting/discovery >/dev/null 2>&1; then
    echo "✅ Collabora ready"
    break
  fi
  sleep 2
done

# ============================================================
# Mammatus
# ============================================================
echo "Starting Mammatus..."
cd /app/web
DATABASE_URL="postgres://mammatus:mammatus@localhost:5432/mammatus" \
DATA_DIR="/data" \
COLLABORA_URL="http://localhost:9980" \
JWT_SECRET="${JWT_SECRET}" \
/root/.bun/bin/bun run src/index.ts &
BUN_PID=$!

echo "✅ Mammatus Cloud ready"


# Returns when a service exits on its own OR when a signal arrives (trap runs).
# `|| true` keeps set -e from skipping the shutdown below.
wait -n "$COOL_PID" "$BUN_PID" || true
echo "⚠️  A service exited unexpectedly; shutting down so Docker can restart us."
shutdown
