#!/usr/bin/env bash
# Points the signing host at a new web server. Run as root on the signing host. It deletes nothing: a dated copy of every
# file it changes is kept. It changes no signing key and starts no service that is off.
#
#   bash relink.sh password      makes the keeper's next database password, and prints only its one-way login check
#                                (safe to share). The password is not used yet and never leaves this server
#   bash relink.sh switch FILE   moves the private link to the new web server. FILE has the same form as network.conf
#
# "switch" first blocks SSH from the new server. It keeps every older block, so the old server stays blocked too. It uses
# the new password only after the new link answers and the new database accepts it. If either fails, the old link comes back.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"
umask 077
[ -e "$ETC/setup-complete" ] || die "setup.sh has not been finished here"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
D="$ETC/relink" NEXT="$ETC/relink/keeper.env" KENV="$ETC/keeper.env" CONF=/etc/wireguard/wg-marque.conf
usage() { die "usage: relink.sh password | relink.sh switch FILE"; }

password() {
  [ ! -e "$NEXT" ] || die "a new password is already waiting in $NEXT. Run switch to use it"
  local db pw
  db="$(sed -nE 's#^DATABASE_URL=postgres://signer_keeper:[A-Za-z0-9_-]+@10\.77\.0\.1:5433/([a-z_]+)$#\1#p' "$KENV")"
  [ -n "$db" ] || die "the current keeper.env is not in the expected form"
  install -d -m 700 -o root -g root "$D"
  pw="$(head -c 36 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
  [ "${#pw}" = 48 ] || die "the password was not made"
  printf 'DATABASE_URL=postgres://signer_keeper:%s@10.77.0.1:5433/%s\n' "$pw" "$db" > "$NEXT"
  unset pw
  "$NODE" "$HERE/scram.mjs" < "$NEXT"
  echo "PASS: the new password is saved on this server and is not used yet. Send only the line above that starts with SCRAM-SHA-256."
}

switch() {
  local f="$1" host port key a old="$CONF.old-$TS" new="$CONF.new-$TS" oldenv="$KENV.old-$TS" t ok=0 block
  local ip4='^([0-9]{1,3}\.){3}[0-9]{1,3}$' ip6='^[0-9a-fA-F:]+(/[0-9]{1,3})?$'
  net() { awk -v k="$1" '$1==k{print $2}' "$f"; }
  host="$(net peer_host)"; port="$(net peer_port)"; key="$(net peer_key)"; mapfile -t block < <(net block_ssh_from)
  [[ "$host" =~ $ip4 ]] && [[ "$port" =~ ^[0-9]{4,5}$ ]] && [[ "$key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || die "the file needs one valid peer_host, peer_port and peer_key"
  [ "${#block[@]}" -gt 0 ] || die "the file needs at least one block_ssh_from address"
  for a in "${block[@]}"; do [[ "$a" =~ $ip4 || "$a" =~ $ip6 ]] || die "a block_ssh_from address is not valid"; done
  printf '%s\n' "${block[@]}" | grep -xF -- "$host" >/dev/null || die "peer_host must also be a block_ssh_from address"
  [ -s "$NEXT" ] || die "run 'relink.sh password' first, and wait until the new web server has its login check"
  [ "$(grep -cE '^(PublicKey|Endpoint) = ' "$CONF")" = 2 ] || die "the link's settings are not in the expected form"
  ! grep -qxF "PublicKey = $key" "$CONF" || die "the link already uses that key, so this is not a new server"
  t="$(ufw status)"; grep -q '^Status: active' <<<"$t" || die "the firewall is off"

  for a in "${block[@]}"; do
    case "$a" in *:*) ufw prepend deny from "$a" to any port 22 proto tcp >/dev/null ;; *) ufw insert 1 deny from "$a" to any port 22 proto tcp >/dev/null ;; esac
  done
  echo "- SSH from the new web server is blocked"

  cp -p -- "$CONF" "$old"; cmp -s "$CONF" "$old" || die "the link's settings could not be copied. The link was not changed"
  sed -E "s#^PublicKey = .*#PublicKey = $key#; s#^Endpoint = .*#Endpoint = $host:$port#" "$old" > "$new"
  grep -qxF "PublicKey = $key" "$new" && grep -qxF "Endpoint = $host:$port" "$new" || die "the new link settings were not written. The link was not changed"

  back() {
    trap - ERR INT TERM HUP
    cp -p -- "$old" "$CONF"
    if [ -e "$oldenv" ]; then cp -p -- "$oldenv" "$KENV"; fi
    systemctl restart wg-quick@wg-marque </dev/null || true
    if systemctl is-active -q marque-signer-keeper; then systemctl restart marque-signer-keeper </dev/null || true; fi
    die "$1. The old link and keeper settings were put back and restarted. Check them with: wg show wg-marque. The new SSH block was kept"
  }
  trap 'back "stopped early"' ERR INT TERM HUP
  cp -p -- "$new" "$CONF"
  systemctl restart wg-quick@wg-marque </dev/null
  for _ in $(seq 1 30); do
    t="$(wg show wg-marque latest-handshakes | awk -v k="$key" '$1==k{print $2}')"
    if [ "${t:-0}" -gt 0 ]; then ok=1; break; fi
    sleep 2
  done
  [ "$ok" = 1 ] || back "the new web server did not answer on the link within a minute"
  echo "- the new web server answered on the link"
  as_user signer-keeper "$NODE" "$OPT/current/ops/signer/db-check.mjs" < "$NEXT" || back "the new database did not accept the new password"
  echo "- the new database accepted the new password"
  cp -p -- "$KENV" "$oldenv"; cmp -s "$KENV" "$oldenv" || back "the keeper's old login could not be copied"
  install -m 600 -o root -g root "$NEXT" "$KENV"
  if systemctl is-active -q marque-signer-keeper; then
    systemctl restart marque-signer-keeper </dev/null
    t="$(/usr/local/sbin/marque-signer-ctl status keeper || true)"
    for _ in $(seq 1 20); do grep -q 'keeper: running' <<<"$t" && break; sleep 3; t="$(/usr/local/sbin/marque-signer-ctl status keeper || true)"; done
    grep -q 'keeper: running' <<<"$t" || back "the keeper did not finish a check with the new login"
    echo "- the keeper restarted and finished a check"
  else
    echo "- the keeper is off, and stays off"
  fi
  mv -n -- "$NEXT" "$D/keeper.env.used-$TS"
  trap - ERR INT TERM HUP
  echo "PASS: the private link now goes to the new web server. The old settings are kept in files ending .old-$TS."
}

case "${1:-}" in
  password) [ $# = 1 ] || usage; password ;;
  switch) [ $# = 2 ] && [ -f "$2" ] || usage; switch "$2" ;;
  *) usage ;;
esac
