#!/bin/bash
set -e

echo "🌩️  Mammatus Cloud starting..."

export JWT_SECRET="${JWT_SECRET:-please-change-this-secret}"

mkdir -p /data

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
sudo -u postgres /usr/lib/postgresql/*/bin/pg_ctl -D "$PG_DATA" -l /var/log/postgresql.log start -w -t 30
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='mammatus'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE USER mammatus WITH PASSWORD 'mammatus' CREATEDB;"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='mammatus'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE DATABASE mammatus OWNER mammatus;"
echo "✅ PostgreSQL ready"

# ============================================================
# Collabora — use THEIR entrypoint with THEIR env vars
# ============================================================
echo "Starting Collabora..."

# These are the env vars the Collabora Docker image respects:
export aliasgroup1="https://mama.dirtsailor.org,http://localhost:3000"
export extra_params="--o:ssl.enable=false --o:ssl.termination=true --o:net.proto=IPv4 --o:logging.level=warning"
export DONT_GEN_SSL_CERT="true"

# Their entrypoint handles everything: permissions, config, coolwsd
# Ensure cool owns its dirs first
chown -R cool:cool /opt/cool /etc/coolwsd
mkdir -p /var/log/coolwsd && chown cool:cool /var/log/coolwsd

sudo -E -u cool /start-collabora-online.sh &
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
wait -n $COOL_PID $BUN_PID
