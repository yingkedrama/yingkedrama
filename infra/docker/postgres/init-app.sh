#!/bin/sh
set -eu

psql --no-psqlrc --set=ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=app_user="$POSTGRES_APP_USER" \
  --set=app_password="$POSTGRES_APP_PASSWORD" \
  --set=app_db="$POSTGRES_DB" <<'SQL'
SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION',
  :'app_user', :'app_password'
) \gexec
GRANT CONNECT ON DATABASE :"app_db" TO :"app_user";
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA app AUTHORIZATION :"app_user";
ALTER ROLE :"app_user" IN DATABASE :"app_db" SET search_path TO app, public;
ALTER ROLE :"app_user" SET timezone TO 'UTC';
ALTER ROLE :"app_user" SET statement_timeout TO '15s';
ALTER ROLE :"app_user" SET lock_timeout TO '3s';
ALTER ROLE :"app_user" SET idle_in_transaction_session_timeout TO '15s';
SQL
