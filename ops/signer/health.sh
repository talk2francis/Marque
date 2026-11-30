#!/bin/bash -p
# Run by a timer every 5 minutes, as root. It changes nothing except its own state files. A problem seen in two checks
# in a row sends one message, and one more when it clears. It lists only services that are set to start at boot.
set -uo pipefail
. /opt/marque-signer/admin/lib.sh
S="$VAR/health"; install -d -m 700 "$S"; touch "$S/last" "$S/open"
P=""; add() { P+="$1"$'\n'; }
for s in $(services 1); do
  [ "$(systemctl is-enabled "marque-signer-$s.service" 2>/dev/null)" = enabled ] || continue
  /usr/local/sbin/marque-signer-ctl status "$s" </dev/null >/dev/null 2>&1 || add "service $s is not working"
done
dumps_off || add "crash dumps are on"
grep -q '^Status: active' <<<"$(ufw status 2>/dev/null)" || add "the firewall is off"
h="$(wg show wg-marque latest-handshakes 2>/dev/null | awk '{print $2}' | head -1)"
[ -n "$h" ] && [ $(( $(date +%s) - h )) -lt 300 ] || add "the private link to the web server is down"
grep -qx 'passwordauthentication no' <<<"$(sshd -T 2>/dev/null)" || add "SSH password login is on"
[ -s "$S/keys.sha256" ] || sha256sum < /root/.ssh/authorized_keys > "$S/keys.sha256"
[ "$(sha256sum < /root/.ssh/authorized_keys)" = "$(cat "$S/keys.sha256")" ] || add "the list of SSH login keys changed"
[ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 85 ] || add "the disk is over 85% full"
f="$(systemctl list-units --failed --no-legend --plain 2>/dev/null | awk '{print $1}' | grep -v '^marque-signer-' | sort | paste -sd' ')"; [ -z "$f" ] || add "failed system services: $f"
now="$(printf '%s' "$P" | sort -u)"
both="$(comm -12 <(printf '%s\n' "$now" | grep .) <(grep . "$S/last"))"
new="$(comm -23 <(printf '%s\n' "$both" | grep .) <(grep . "$S/open"))"
gone="$(comm -13 <(printf '%s\n' "$now" | grep .) <(grep . "$S/open"))"
# If a message cannot be sent, the state stays as it was, so the next check tries again. With no private chat saved
# (exit 2), the system log is the only place it goes, so it counts as sent.
tell() { /opt/marque-signer/admin/notify.sh "$1"; local r=$?; [ "$r" = 0 ] || [ "$r" = 2 ]; }
ok=1
[ -z "$new" ] || tell "Signing server PROBLEM: $(paste -sd';' <<<"$new")" || ok=0
[ -z "$gone" ] || tell "Signing server fixed: $(paste -sd';' <<<"$gone")" || ok=0
printf '%s\n' "$now" | grep . > "$S/last"
if [ "$ok" = 1 ]; then { comm -12 <(printf '%s\n' "$now" | grep .) <(grep . "$S/open"); printf '%s\n' "$new"; } | grep . | sort -u > "$S/open.new"; mv "$S/open.new" "$S/open"; fi
exit 0
