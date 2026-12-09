#!/bin/bash -p
# Run by PAM (pam_exec, session, optional) after a successful SSH login on the web server. It must never delay or stop
# a login: it starts the sender in the background and always exits 0. The message has no full address. Every login is
# written to the system log, then sent to the private operations chat that production already uses for ops-only
# alerts (MARQUE_TELEGRAM_OPS_CHAT_ID, verified private at install). Settings are read by name as text, never run, and
# the token goes to curl through standard input. Same shape as ops/signer/login-alert.sh (DD 01.2).
[ "${PAM_TYPE:-}" = open_session ] || exit 0
(
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
  S=/root/.marque/secrets.env
  who="$(tr -cd 'a-z0-9_-' <<<"${PAM_USER:-?}" | cut -c1-32)"
  fp="$(journalctl --no-pager -q -o cat -t sshd -t sshd-session -n 20 2>/dev/null | grep 'Accepted ' | tail -1 | grep -oE 'SHA256:[A-Za-z0-9+/]+' | tail -c 5)"
  src="$(sed -E 's/^([0-9]+\.[0-9]+)\..*/\1.x.x/; t; s/^([0-9a-fA-F]+:[0-9a-fA-F]+):.*/\1:…/; t; s/.*/unknown/' <<<"${PAM_RHOST:-}")"
  msg="Web server: SSH login as $who, key ending ${fp:-unknown}, $(date -u +'%F %T') UTC, from $src"
  logger -t marque-login-alert -- "$msg"
  [ "$(stat -c '%U %a' "$S" 2>/dev/null)" = "root 600" ] || { logger -t marque-login-alert -- 'settings file missing or not private; not sent'; exit 0; }
  T="$(sed -nE 's/^MARQUE_TELEGRAM_BOT_TOKEN=([0-9]{5,20}:[A-Za-z0-9_-]{20,128})$/\1/p' "$S" | head -n 1)"
  C="$(sed -nE 's/^MARQUE_TELEGRAM_OPS_CHAT_ID=(-?[1-9][0-9]{4,19})$/\1/p' "$S" | head -n 1)"
  [ -n "$T" ] && [ -n "$C" ] || { logger -t marque-login-alert -- 'operations chat settings missing; not sent'; exit 0; }
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$T" |
    curl -q -fsS --proto =https --max-time 8 -o /dev/null --config - --data-urlencode "chat_id=$C" --data-urlencode "text=$msg" 2>/dev/null ||
    logger -t marque-login-alert -- 'Telegram send failed'
) </dev/null >/dev/null 2>&1 &
disown
exit 0
