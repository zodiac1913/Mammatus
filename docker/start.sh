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
# Override OnlyOffice config to disable JWT and use local postgres
# ============================================================
cp /mammatus-onlyoffice-override.json /etc/onlyoffice/documentserver/local.json

# ============================================================
# Hand off to OnlyOffice's entrypoint (starts supervisor, nginx, etc.)
# ============================================================
echo "Starting OnlyOffice Document Server..."
exec /app/ds/run-document-server.sh
