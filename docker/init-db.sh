#!/bin/bash
# This runs during PostgreSQL initialization
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<-EOSQL
    CREATE USER mammatus WITH PASSWORD 'mammatus' CREATEDB;
    CREATE DATABASE mammatus OWNER mammatus;
EOSQL
