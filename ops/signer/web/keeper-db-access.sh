#!/usr/bin/env bash
# Run on the web server:   keeper-db-access.sh ADMIN_DATABASE_URL OUTPUT_FILE
# Creates (or resets) the keeper's database login with only the access it needs, and writes its address to OUTPUT_FILE
# for the signing host. The password is random. It is never printed or passed as an argument.
set -euo pipefail
[ $# = 2 ] || { echo "usage: keeper-db-access.sh ADMIN_DATABASE_URL OUTPUT_FILE"; exit 1; }
URL="$1"; OUT="$2"; umask 077
[ ! -e "$OUT" ] || { echo "FAIL: $OUT already exists"; exit 1; }
DB="$(psql "$URL" -XAtc 'select current_database()')"; [[ "$DB" =~ ^[a-z_]+$ ]] || { echo "FAIL: unexpected database name"; exit 1; }
PW="$(head -c 36 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
psql "$URL" -XqAt -v ON_ERROR_STOP=1 >/dev/null <<SQL
set log_statement = 'none'; set log_min_duration_statement = -1; set log_min_error_statement = 'panic';
set lock_timeout = '2s'; set password_encryption = 'scram-sha-256';
do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'signer_keeper') then create role signer_keeper; end if; end \$\$;
begin;
alter role signer_keeper login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 3 password '$PW';
alter role signer_keeper set statement_timeout = '15s';
alter role signer_keeper set idle_in_transaction_session_timeout = '15s';
revoke all on all tables in schema public from signer_keeper;
grant connect on database $DB to signer_keeper;
grant usage on schema public to signer_keeper;
grant select (chain_id, job_id, state, intent_id, provider) on commerce_job to signer_keeper;
grant select, insert, update on worker_status to signer_keeper;
alter table worker_status enable row level security;
drop policy if exists signer_keeper_row on worker_status;
create policy signer_keeper_row on worker_status to signer_keeper using (worker = 'keeper') with check (worker = 'keeper');
commit;
SQL
printf 'DATABASE_URL=postgres://signer_keeper:%s@10.77.0.1:5433/%s\n' "$PW" "$DB" > "$OUT"
unset PW
echo "PASS: the keeper's database login is ready; its address is in $OUT"
