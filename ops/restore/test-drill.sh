#!/usr/bin/env bash
# CI test, after a drill run: what the drill site serves and refuses. Run as root:   bash test-drill.sh HOST
set -uo pipefail
H="$1"; bad=0; PW="$(cat /root/restore/site-password.txt)"
code() { curl -sk -o /dev/null -w '%{http_code}' -m 60 --resolve "$H:443:127.0.0.1" --resolve "$H:80:127.0.0.1" "$@"; }
want() { local got; got="$(code "${@:3}")"; if [ "$got" = "$2" ]; then echo "ok   $1: $got"; else echo "FAIL $1: $got, not $2"; bad=1; fi; }
say() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: '$2', not '$3'"; bad=1; fi; }
# Reads the password from curl's settings on its input, so it is never on a command line.
login() { printf 'user = "marque:%s"\n' "$PW"; }

for p in / /register /quest /status /api/health "/api/v1/marketplace?limit=3"; do
  got="$(login | code -K - "https://$H$p")"; say "with the password, $p gives 200" "$got" 200
done
want "without the password" 401 "https://$H/"
want "with a wrong password" 401 -u marque:wrong "https://$H/"
for m in POST PUT PATCH DELETE; do
  got="$(login | code -K - -X "$m" "https://$H/api/health")"; say "with the password, $m is refused" "$got" 403
done
want "plain HTTP only redirects" 308 "http://$H/"
other="$(curl -sk -o /dev/null -w '%{http_code}' -m 20 --resolve "marque.trade:443:127.0.0.1" https://marque.trade/ || true)"
say "another host name gets no site" "$other" 000
say "search engines are told not to list it" "$(login | curl -sk -K - -D - -o /dev/null --resolve "$H:443:127.0.0.1" "https://$H/" | tr -d '\r' | grep -i '^x-robots-tag:' | tr 'A-Z' 'a-z')" "x-robots-tag: noindex, nofollow"

pg() { ( cd / && sudo -u postgres psql -XAt -d marque -c "$1" ); }
say "the test row was restored" "$(pg "select status->>'note' from worker_status where worker = 'keeper'")" "restore test"
say "the keeper's row rule was restored without its login" "$(pg "select count(*) from pg_policy where polname = 'signer_keeper_row'")/$(pg "select count(*) from pg_roles where rolname = 'signer_keeper'")" "1/0"
say "the website's login owns the tables" "$(pg "select distinct tableowner from pg_tables where schemaname = 'public'")" marque
say "web and edge listen only on this server" "$(ss -tlnH '( sport = :3200 or sport = :3190 )' | awk '{print $4}' | sed 's/:[0-9]*$//' | sort -u | paste -sd' ')" 127.0.0.1
say "the settings file is private" "$(stat -c '%a' /root/.marque/secrets.env)/$(stat -c '%a' /root/restore/site-password.txt)/$(stat -c '%a' /root/restore/caddy.env)" "600/600/600"
say "the settings hold no signing key or wallet password" "$(grep -ciE '^[A-Z0-9_]*(_PK|PRIVATE_?KEY|WALLET_PASSWORD|SESSION_MASTER)=' /root/.marque/secrets.env)" 0
say "the firewall is on" "$(ufw status | head -1)" "Status: active"
[ "$bad" = 0 ] && echo "PASS: the drill copy can be read with its password and refuses everything else" || { echo "FAIL"; exit 1; }
