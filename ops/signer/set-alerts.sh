#!/usr/bin/env bash
# Run as root on the signing host, from your own terminal:   bash set-alerts.sh
# First create a new Telegram bot with @BotFather, used for nothing else, and send it any message from your own account.
# Paste its token when asked. It is not shown, saved in the shell history or passed as an argument.
# The script finds your private chat with the bot, refuses any group, saves the settings for root only and sends a test.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"
[ $# = 0 ] && [ -t 0 ] || die "run this in a terminal, with no options"
read -rsp "Bot token (hidden): " T; echo
[[ "$T" =~ ^[0-9]{6,}:[A-Za-z0-9_-]{30,}$ ]] || die "that is not a bot token"
tg() { local m="$1"; shift; printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$T" "$m" | curl -q -sS --max-time 15 --config - "$@"; }
ID="$(tg getUpdates | python3 -I -c '
import json, sys
try: r = json.load(sys.stdin)["result"]
except Exception: r = []
ids = {u["message"]["chat"]["id"] for u in r if "message" in u and u["message"]["chat"].get("type") == "private" and not u["message"]["from"].get("is_bot")}
print(ids.pop() if len(ids) == 1 else "")' || true)"
[[ "$ID" =~ ^[1-9][0-9]{4,}$ ]] || die "could not find exactly one private chat with the bot; nothing was saved. Send the bot a message from your own account and try again"
N="$(mktemp "$ETC/.alert.XXXXXX")"; chmod 600 "$N"
printf 'ALERT_BOT_TOKEN=%s\nALERT_CHAT_ID=%s\n' "$T" "$ID" > "$N"; mv "$N" "$ETC/alert.env"
OK="$(tg sendMessage --data-urlencode "chat_id=$ID" --data-urlencode "text=Signing server: login alerts are on." | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("ok"))' || true)"
unset T
[ "$OK" = True ] || die "the settings were saved, but the test message was not sent"
echo "PASS: login alerts go to your private chat. Check that the test message arrived."
