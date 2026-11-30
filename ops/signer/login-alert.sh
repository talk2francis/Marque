#!/bin/bash -p
# Run by PAM after a successful SSH login. It must never delay or stop a login: it starts the sender in the background
# and always exits 0. The message has no full address. Settings: /etc/marque-signer/alert.env (root only); without that
# file, the login is only written to the system log.
[ "${PAM_TYPE:-}" = open_session ] || exit 0
(
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
  who="$(tr -cd 'a-z0-9_-' <<<"${PAM_USER:-?}" | cut -c1-32)"
  fp="$(journalctl --no-pager -q -o cat -t sshd -t sshd-session -n 20 2>/dev/null | grep 'Accepted ' | tail -1 | grep -oE 'SHA256:[A-Za-z0-9+/]+' | tail -c 5)"
  src="$(sed -E 's/^([0-9]+\.[0-9]+)\..*/\1.x.x/; t; s/^([0-9a-fA-F]+:[0-9a-fA-F]+):.*/\1:…/; t; s/.*/unknown/' <<<"${PAM_RHOST:-}")"
  msg="Signing server: SSH login as $who, key ending ${fp:-unknown}, $(date -u +'%F %T') UTC, from $src"
  logger -t marque-login-alert -- "$msg"
  [ -r /etc/marque-signer/alert.env ] || exit 0
  . /etc/marque-signer/alert.env
  # The token goes to curl through standard input, so it does not show up in the process list.
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$ALERT_BOT_TOKEN" | curl -sS --max-time 8 -o /dev/null --config - --data-urlencode "chat_id=$ALERT_CHAT_ID" --data-urlencode "text=$msg"
) </dev/null >/dev/null 2>&1 &
disown
exit 0
