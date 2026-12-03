#!/usr/bin/env bash
# Run on the web server:
#   keeper-db-access.sh create DATABASE_NAME OUTPUT_FILE   makes the login, and writes its address to OUTPUT_FILE
#   keeper-db-access.sh grants DATABASE_NAME               only sets its access again; the password does not change
#   keeper-db-access.sh create-from-check DATABASE_NAME CHECK_FILE   on a new web server: makes the login from the one-way
#       login check printed by "relink.sh password" on the signing host. The password itself never leaves that host
# The login can read five columns of commerce_job. Once the worker_status table exists, it can also use its own row there.
# "create" makes a random password. It is never printed or passed as an argument.
set -euo pipefail
usage() { echo "usage: keeper-db-access.sh create DATABASE_NAME OUTPUT_FILE | grants DATABASE_NAME | create-from-check DATABASE_NAME CHECK_FILE"; exit 1; }
MODE="${1:-}"; umask 077
case "$MODE" in
  create) [ $# = 3 ] || usage; OUT="$3"; [ ! -e "$OUT" ] || { echo "FAIL: $OUT already exists"; exit 1; } ;;
  grants) [ $# = 2 ] || usage ;;
  create-from-check)
    [ $# = 3 ] && [ -f "$3" ] || usage
    CHECK="$(cat "$3")"
    [[ "$CHECK" =~ ^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$ ]] || { echo "FAIL: $3 must hold exactly one SCRAM-SHA-256 line"; exit 1; } ;;
  *) usage ;;
esac
# Uses the local postgres admin login over its socket, so there is no admin address or password to protect.
NAME="$2"; [[ "$NAME" =~ ^[a-z][a-z0-9_]{0,62}$ && "$NAME" != postgres ]] || { echo "FAIL: unexpected database name"; exit 1; }
sql() { ( cd / && setpriv --reuid=postgres --regid=postgres --init-groups psql -d "$NAME" -XqAt -v ON_ERROR_STOP=1 "$@" ); }
DB="$(sql -c 'select current_database()')"; [ "$DB" = "$NAME" ] || { echo "FAIL: wrong database"; exit 1; }
HAS="$(sql -c "select count(*) from pg_roles where rolname = 'signer_keeper'")"
if [ "$MODE" = create ]; then
  [ "$HAS" = 0 ] || { echo "FAIL: the login already exists; nothing was changed"; exit 1; }
  PW="$(head -c 36 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
  # Written first, so a login can never exist without its saved address.
  printf 'DATABASE_URL=postgres://signer_keeper:%s@10.77.0.1:5433/%s\n' "$PW" "$DB" > "$OUT"
  sql >/dev/null <<SQL || { rm -f -- "$OUT"; echo "FAIL: the login was not created"; exit 1; }
set log_statement = 'none'; set log_min_duration_statement = -1; set log_min_error_statement = 'panic';
set password_encryption = 'scram-sha-256';
begin;
create role signer_keeper login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 3 password '$PW';
alter role signer_keeper set statement_timeout = '15s';
alter role signer_keeper set idle_in_transaction_session_timeout = '15s';
commit;
SQL
  unset PW
elif [ "$MODE" = create-from-check ]; then
  [ "$HAS" = 0 ] || { echo "FAIL: the login already exists; nothing was changed"; exit 1; }
  # Postgres stores a SCRAM-SHA-256 line exactly as given, instead of treating it as a password.
  sql >/dev/null <<SQL || { echo "FAIL: the login was not created"; exit 1; }
set log_statement = 'none'; set log_min_duration_statement = -1; set log_min_error_statement = 'panic';
begin;
create role signer_keeper login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 3 password '$CHECK';
alter role signer_keeper set statement_timeout = '15s';
alter role signer_keeper set idle_in_transaction_session_timeout = '15s';
commit;
SQL
else
  [ "$HAS" = 1 ] || { echo "FAIL: the login does not exist"; exit 1; }
fi
sql >/dev/null <<SQL
set lock_timeout = '2s';
begin;
revoke all on all tables in schema public from signer_keeper;
grant connect on database $DB to signer_keeper;
grant usage on schema public to signer_keeper;
grant select (chain_id, job_id, state, intent_id, provider) on commerce_job to signer_keeper;
commit;
SQL
# The rule below names no login. A backup includes the rule but not logins, so naming one would stop a restore on a
# server that does not have it. Only signer_keeper is granted access to the table; its owner is not limited by the rule.
if [ "$(sql -c "select to_regclass('public.worker_status') is not null")" = t ]; then
  sql >/dev/null <<'SQL'
set lock_timeout = '2s'; set client_min_messages = warning;
begin;
grant select, insert, update on worker_status to signer_keeper;
alter table worker_status enable row level security;
drop policy if exists signer_keeper_row on worker_status;
create policy signer_keeper_row on worker_status using (worker = 'keeper') with check (worker = 'keeper');
commit;
SQL
  echo "PASS: the keeper's login can read the jobs columns and use its own status row"
else
  echo "PASS: the keeper's login can read the jobs columns. The status table does not exist yet, so run \"grants\" once it does."
fi
