#!/usr/bin/env bash
# CI test, after a --rebuild run: the site answers only on this server, and nothing else was started.
# Run as root:   bash test-rebuild.sh SETTINGS_FILE
set -uo pipefail
S="$1"; bad=0
say() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: '$2', not '$3'"; bad=1; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' -m 60 "$1"; }
say "the home page answers on this server" "$(code http://127.0.0.1:3200/)" 200
say "/api/health answers on this server" "$(code http://127.0.0.1:3200/api/health)" 200
say "web and edge listen only on this server" "$(ss -tlnH '( sport = :3200 or sport = :3190 )' | awk '{print $4}' | sed 's/:[0-9]*$//' | sort -u | paste -sd' ')" 127.0.0.1
say "nothing listens on the web ports" "$(ss -tlnH '( sport = :80 or sport = :443 )' | wc -l)" 0
say "the firewall is on, and lets in only SSH" "$(ufw status | awk '/^[0-9]/{print $1}' | sort -u | paste -sd' ')/$(ufw status | head -1)" "22/tcp/Status: active"
say "Caddy was not installed by the script" "$(ls /root/restore/downloads | grep -c caddy)" 0
say "only the website and its cache are running" "$(systemctl list-units --no-legend --plain --type=service --state=running 'marque*' | awk '{print $1}' | sort | paste -sd' ')" "marque-restore-edge.service marque-restore-web.service"
say "the settings file is private" "$(stat -c '%U %a' /root/.marque/secrets.env)" "root 600"
# PM2 keeps quotes as part of a value, so its settings must match the given file exactly.
say "PM2's settings have the exact database address" "$(cd /root/marque && node -e "process.stdout.write(require('./ecosystem.config.cjs').apps.find((a) => a.name === 'marque-probe').env.DATABASE_URL)" | sha256sum | cut -c1-64)" "$(sed -n 's/^DATABASE_URL=//p' "$S" | tr -d '\n' | sha256sum | cut -c1-64)"
[ "$bad" = 0 ] && echo "PASS: the rebuilt site is private, and only the website and its cache are running" || { echo "FAIL"; exit 1; }
