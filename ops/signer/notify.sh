#!/bin/bash -p
# notify.sh MESSAGE    Writes a message to the system log, and sends it to the founder's private Telegram chat if
# set-alerts.sh has saved one. It never sends to a group: private chat IDs are positive and group IDs are negative.
# The settings are read as text and never run. The token goes to curl through standard input.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
msg="$(tr -cd '\40-\176' <<<"${1:-}" | cut -c1-900)"; [ -n "$msg" ] || exit 1
logger -t marque-signer-alert -- "$msg"
E=/etc/marque-signer/alert.env
[ "$(stat -c '%U %a' "$E" 2>/dev/null)" = "root 600" ] || exit 2
T="$(sed -nE 's/^ALERT_BOT_TOKEN=([0-9]{6,}:[A-Za-z0-9_-]{30,})$/\1/p' "$E")"
C="$(sed -nE 's/^ALERT_CHAT_ID=([1-9][0-9]{4,})$/\1/p' "$E")"
[ -n "$T" ] && [ -n "$C" ] || exit 2
printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$T" | curl -q -fsS --max-time 8 -o /dev/null --config - --data-urlencode "chat_id=$C" --data-urlencode "text=$msg" 2>/dev/null || exit 3
