#!/usr/bin/env bash
# Points the signing host at a new web server. Run as root on the signing host. It deletes nothing: a dated copy of every
# file it changes is kept. It changes no signing key and leaves the keeper stopped.
#
#   bash relink.sh password [DB] makes the keeper's next database password, and prints only its one-way login check
#                                (safe to share). The password is not used yet and never leaves this server
#   bash relink.sh switch FILE   moves the private link to the new web server. FILE has the same form as network.conf
#   bash relink.sh back TS       restores a dated link and keeper login, after checking both can connect
#   bash relink.sh reuse TS DB   keeps a rehearsed new-server password and stages it for a different database
#
# "switch" first blocks SSH from the new server. It keeps every older block, so the old server stays blocked too. It uses
# the new password only after the new link answers and the new database accepts it. If either fails, the old link comes back.
set -Eeuo pipefail
cd /
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"
umask 077
[ -e "$ETC/setup-complete" ] || die "setup.sh has not been finished here"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
D="$ETC/relink" NEXT="$ETC/relink/keeper.env" KENV="$ETC/keeper.env" CONF=/etc/wireguard/wg-marque.conf
usage() { die "usage: relink.sh password [DB] | relink.sh switch FILE | relink.sh back TIMESTAMP | relink.sh reuse TIMESTAMP DB"; }
exec 9>"$ETC/.relink.lock"
flock -n 9 || die "another relink command is running"

key_of() { sed -nE 's#^PublicKey = ([A-Za-z0-9+/]{43}=)$#\1#p' "$1"; }
valid_db() { [[ "$1" =~ ^[a-z][a-z0-9_]{0,62}$ && "$1" != postgres ]]; }
valid_stamp() { [[ "$1" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; }
keeper_stopped() {
  [ "$(systemctl show -p ActiveState --value marque-signer-keeper.service)" = inactive ] ||
    die "stop the keeper before moving the link"
}
valid_pair() {
  local f key
  for f in "$1" "$2"; do
    [ -f "$f" ] && [ ! -L "$f" ] && [ "$(stat -c '%u %a' "$f")" = '0 600' ] ||
      die "a link or keeper settings file is missing or is not private"
  done
  key="$(key_of "$1")"
  [[ "$key" =~ ^[A-Za-z0-9+/]{43}=$ ]] &&
    [ "$(grep -cE '^(PublicKey|Endpoint) = ' "$1")" = 2 ] || die "unexpected link settings"
}
activate() {
  local target_conf="$1" target_env="$2" action="$3" old="$CONF.old-$TS" oldenv="$KENV.old-$TS" key t started
  keeper_stopped
  valid_pair "$CONF" "$KENV"
  valid_pair "$target_conf" "$target_env"
  key="$(key_of "$target_conf")"
  [ "$key" != "$(key_of "$CONF")" ] || die "the link already uses that peer"
  [ ! -e "$old" ] && [ ! -e "$oldenv" ] || die "settings already saved at this timestamp; try again in a second"
  cp -p -- "$CONF" "$old"
  cp -p -- "$KENV" "$oldenv"
  cmp -s "$CONF" "$old" && cmp -s "$KENV" "$oldenv" || die "current settings could not be saved"

  recover() {
    trap - ERR INT TERM HUP
    if cp -p -- "$old" "$CONF" && install -m 600 -o root -g root "$oldenv" "$KENV" &&
      systemctl restart wg-quick@wg-marque </dev/null; then
      die "$1. Previous settings restored. Verify the link before starting the keeper"
    fi
    die "$1. Automatic recovery failed. Keep the keeper stopped and retain the saved settings"
  }
  trap 'recover "the link change stopped early"' ERR INT TERM HUP
  cp -p -- "$target_conf" "$CONF"
  started="$(date -u +%s)"
  systemctl restart wg-quick@wg-marque </dev/null
  for _ in {1..30}; do
    t="$(wg show wg-marque latest-handshakes | awk -v k="$key" '$1==k{print $2}')"
    if [[ "$t" =~ ^[0-9]+$ ]] && [ "$t" -ge "$started" ]; then break; fi
    sleep 2
  done
  [[ "$t" =~ ^[0-9]+$ ]] && [ "$t" -ge "$started" ] || recover "no fresh handshake with the selected peer"
  echo "- the selected peer answered on the link"
  as_user signer-keeper "$NODE" "$OPT/current/ops/signer/db-check.mjs" < "$target_env" ||
    recover "the selected database did not accept the keeper login"
  echo "- the selected database accepted the keeper login"
  install -m 600 -o root -g root "$target_env" "$KENV"
  if [ "$action" = switch ]; then mv --no-clobber -- "$NEXT" "$D/keeper.env.used-$TS"; fi
  trap - ERR INT TERM HUP
  echo "PASS: $action finished. The keeper stays stopped. Previous settings end in .old-$TS."
}

password() {
  [ ! -e "$NEXT" ] || die "a new password is already waiting in $NEXT. Run switch to use it"
  local db pw
  db="${1:-$(sed -nE 's#^DATABASE_URL=postgres://signer_keeper:[A-Za-z0-9_-]+@10\.77\.0\.1:5433/([a-z][a-z0-9_]*)$#\1#p' "$KENV")}"
  valid_db "$db" || die "the keeper database name is invalid"
  install -d -m 700 -o root -g root "$D"
  pw="$(head -c 36 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
  [ "${#pw}" = 48 ] || die "the password was not made"
  printf 'DATABASE_URL=postgres://signer_keeper:%s@10.77.0.1:5433/%s\n' "$pw" "$db" > "$NEXT"
  unset pw
  "$NODE" "$HERE/scram.mjs" < "$NEXT"
  echo "PASS: the new password is saved on this server and is not used yet. Send only the line above that starts with SCRAM-SHA-256."
}

reuse() {
  valid_stamp "$1" && valid_db "$2" || die "give the switch timestamp and final database name"
  [ ! -e "$NEXT" ] && [ ! -L "$NEXT" ] || die "a keeper login is already staged"
  local used="$D/keeper.env.used-$1" pattern line
  [ -f "$used" ] && [ ! -L "$used" ] && [ "$(stat -c '%u %a' "$used")" = '0 600' ] ||
    die "the rehearsed keeper login is missing or is not private"
  line="$(cat "$used")"
  pattern='^(DATABASE_URL=postgres://signer_keeper:[A-Za-z0-9_-]{40,}@10\.77\.0\.1:5433/)[a-z][a-z0-9_]{0,62}$'
  [[ "$line" =~ $pattern ]] || die "the rehearsed keeper login format is invalid"
  printf '%s%s\n' "${BASH_REMATCH[1]}" "$2" > "$NEXT"
  echo "PASS: the rehearsed keeper login is staged for the final database."
}

switch() {
  local f="$1" host port key a new="$CONF.new-$TS" t block sender="${SSH_CONNECTION:-}"
  net() { awk -v k="$1" '$1==k{print $2}' "$f"; }
  host="$(net peer_host)"; port="$(net peer_port)"; key="$(net peer_key)"; mapfile -t block < <(net block_ssh_from)
  [[ "$port" =~ ^[1-9][0-9]{0,4}$ && "$port" -le 65535 && "$key" =~ ^[A-Za-z0-9+/]{43}=$ ]] ||
    die "the file needs one valid peer_port and peer_key"
  [ "${#block[@]}" -gt 0 ] || die "the file needs at least one block_ssh_from address"
  python3 -I - "$host" "${sender%% *}" "${block[@]}" <<'PY' || die "invalid peer or SSH block, or the current login would be blocked"
import ipaddress
import sys

try:
    ipaddress.IPv4Address(sys.argv[1])
    sender = ipaddress.ip_address(sys.argv[2]) if sys.argv[2] else None
    sender = getattr(sender, "ipv4_mapped", None) or sender
    networks = [ipaddress.ip_network(address) for address in sys.argv[3:]]
except ValueError:
    sys.exit(1)
if any(network.prefixlen < (32 if network.version == 4 else 48) or
       (sender is not None and sender in network) for network in networks):
    sys.exit(1)
PY
  printf '%s\n' "${block[@]}" | grep -xF -- "$host" >/dev/null || die "peer_host must also be a block_ssh_from address"
  [ -s "$NEXT" ] || die "run 'relink.sh password' first, and wait until the new web server has its login check"
  keeper_stopped
  valid_pair "$CONF" "$KENV"
  [ "$(grep -cE '^(PublicKey|Endpoint) = ' "$CONF")" = 2 ] || die "the link's settings are not in the expected form"
  ! grep -qxF "PublicKey = $key" "$CONF" || die "the link already uses that key, so this is not a new server"
  t="$(ufw status)"; grep -q '^Status: active' <<<"$t" || die "the firewall is off"

  for a in "${block[@]}"; do
    case "$a" in *:*) ufw prepend deny from "$a" to any port 22 proto tcp >/dev/null ;; *) ufw insert 1 deny from "$a" to any port 22 proto tcp >/dev/null ;; esac
  done
  echo "- SSH from the new web server is blocked"

  [ ! -e "$new" ] || die "candidate already saved at this timestamp; try again in a second"
  sed -E "s#^PublicKey = .*#PublicKey = $key#; s#^Endpoint = .*#Endpoint = $host:$port#" "$CONF" > "$new"
  grep -qxF "PublicKey = $key" "$new" && grep -qxF "Endpoint = $host:$port" "$new" || die "the new link settings were not written. The link was not changed"

  [ ! -e "$D/keeper.env.used-$TS" ] || die "a used login already exists at this timestamp"
  activate "$new" "$NEXT" switch
}

back() {
  valid_stamp "$1" || die "use the timestamp printed by the earlier link change"
  activate "$CONF.old-$1" "$KENV.old-$1" back
}

case "${1:-}" in
  password) [ $# -le 2 ] || usage; password "${2:-}" ;;
  switch) [ $# = 2 ] && [ -f "$2" ] || usage; switch "$2" ;;
  back) [ $# = 2 ] || usage; back "$2" ;;
  reuse) [ $# = 3 ] || usage; reuse "$2" "$3" ;;
  *) usage ;;
esac
