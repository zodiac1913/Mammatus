#!/bin/bash
set -e

echo "🌩️  Mammatus Cloud starting..."

# Set defaults
export JWT_SECRET="${JWT_SECRET:-please-change-this-secret}"
export DB_TYPE="postgres"
export DB_HOST="localhost"
export DB_PORT="5432"
export DB_NAME="onlyoffice"
export DB_USER="onlyoffice"
export DB_PWD="onlyoffice"

# DISABLE OnlyOffice JWT entirely — we handle auth at our layer
export JWT_ENABLED="false"

# Tell OnlyOffice its external URL uses port 3000
export DS_EXTERNAL_LISTENER_URL="http://localhost:3000"

# Inject JWT_SECRET into our supervisor config
sed -i "s|JWT_SECRET=\"mammatus-jwt-placeholder\"|JWT_SECRET=\"${JWT_SECRET}\"|g" /etc/supervisor/conf.d/mammatus.conf

# Ensure data dir exists
mkdir -p /data

# ============================================================
# Initialize and Start PostgreSQL
# ============================================================
PG_DATA="/var/lib/postgresql/data"

# Ensure postgres user owns its directories
mkdir -p "$PG_DATA"
mkdir -p /run/postgresql
chown -R postgres:postgres /var/lib/postgresql
chown postgres:postgres /run/postgresql
touch /var/log/postgresql.log
chown postgres:postgres /var/log/postgresql.log

if [ ! -f "$PG_DATA/PG_VERSION" ]; then
    echo "Initializing PostgreSQL..."
    sudo -u postgres /usr/lib/postgresql/16/bin/initdb -D "$PG_DATA"

    # Allow local TCP connections
    echo "listen_addresses = '127.0.0.1'" >> "$PG_DATA/postgresql.conf"
    echo "port = 5432" >> "$PG_DATA/postgresql.conf"
    cat > "$PG_DATA/pg_hba.conf" << 'PGHBA'
local   all   all                 trust
host    all   all   127.0.0.1/32  trust
host    all   all   ::1/128       trust
PGHBA
    chown -R postgres:postgres "$PG_DATA"
fi

# Start PostgreSQL
echo "Starting PostgreSQL..."
touch /var/log/postgresql.log
chown postgres:postgres /var/log/postgresql.log
sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl -D "$PG_DATA" -l /var/log/postgresql.log start -w -t 30

# Create databases
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='onlyoffice'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE USER onlyoffice WITH PASSWORD 'onlyoffice';"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='onlyoffice'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE DATABASE onlyoffice OWNER onlyoffice;"

sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='mammatus'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE USER mammatus WITH PASSWORD 'mammatus' CREATEDB;"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='mammatus'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE DATABASE mammatus OWNER mammatus;"

echo "✅ PostgreSQL ready"

# ============================================================
# Disable JWT after OnlyOffice entrypoint finishes
# We run their entrypoint in background, wait for it to set up,
# then force-disable JWT in the config and restart docservice
# ============================================================

# Run OnlyOffice entrypoint in background
/app/ds/run-document-server.sh &
DS_PID=$!

# Wait for docservice to start
echo "Waiting for OnlyOffice to initialize..."
for i in $(seq 1 60); do
  if curl -s http://localhost:8000/healthcheck >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

# Now force-disable JWT and neuter branding/limits
echo "Neutering OnlyOffice..."
python3 -c "
import json
try:
    with open('/etc/onlyoffice/documentserver/local.json', 'r') as f:
        config = json.load(f)
    # Disable all token checks
    if 'services' not in config:
        config['services'] = {}
    if 'CoAuthoring' not in config['services']:
        config['services']['CoAuthoring'] = {}
    if 'token' not in config['services']['CoAuthoring']:
        config['services']['CoAuthoring']['token'] = {}
    config['services']['CoAuthoring']['token']['enable'] = {
        'request': {'inbox': False, 'outbox': False},
        'browser': False
    }
    # Disable storage URL signing
    if 'storage' not in config:
        config['storage'] = {}
    if 'fs' not in config['storage']:
        config['storage']['fs'] = {}
    config['storage']['fs']['secretString'] = ''
    # Remove connection limits
    config['services']['CoAuthoring']['server'] = config['services']['CoAuthoring'].get('server', {})
    config['services']['CoAuthoring']['server']['editorStatRecovery'] = False
    # Tell OnlyOffice its public URL is port 3000 (not 8000)
    config['services']['CoAuthoring']['server']['siteUrl'] = 'http://localhost:3000/'
    # Disable license check warnings
    if 'license' not in config:
        config['license'] = {}
    config['license']['connections'] = 9999
    config['license']['usersCount'] = 9999
    config['license']['usersExpire'] = 99999
    with open('/etc/onlyoffice/documentserver/local.json', 'w') as f:
        json.dump(config, f, indent=2)
    print('OnlyOffice neutered: JWT disabled, limits removed')
except Exception as e:
    print(f'Warning: could not neuter OnlyOffice: {e}')
"

# Restart docservice to pick up the config change
supervisorctl restart ds:docservice 2>/dev/null || true
echo "✅ OnlyOffice neutered"

# Wait for the background process (keeps container alive)
wait $DS_PID
