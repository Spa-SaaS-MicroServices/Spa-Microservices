#!/bin/sh
set -eu
for name in identity catalog workforce booking payment notification; do
  # Fixed identifiers only. No business tables/seed in this phase.
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<EOSQL
CREATE ROLE ${name}_app LOGIN PASSWORD '${name}_local' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE ${name}_db;
REVOKE CONNECT ON DATABASE ${name}_db FROM PUBLIC;
GRANT CONNECT ON DATABASE ${name}_db TO ${name}_app;
EOSQL
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${name}_db" <<EOSQL
CREATE EXTENSION IF NOT EXISTS btree_gist;
GRANT USAGE ON SCHEMA public TO ${name}_app;
ALTER DEFAULT PRIVILEGES FOR ROLE spa_admin IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${name}_app;
ALTER DEFAULT PRIVILEGES FOR ROLE spa_admin IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${name}_app;
EOSQL
done
