#!/usr/bin/env bash
# Exercise the real relink script with a disposable root and stand-ins for host services.
set -euo pipefail
export LC_ALL=C
test "$(id -u)" = 0
work="$(mktemp -d)"
script="$(dirname "$(realpath "$0")")/../relink.sh"
export test_root="$work"
mkdir -p "$work/etc/relink" "$work/wireguard"
sed "s@/etc/wireguard/@$work/wireguard/@g" "$script" > "$work/relink.sh"
cat > "$work/lib.sh" <<'STUB'
ETC="$test_root/etc"
OPT="$test_root/opt"
NODE=node
die() { echo "FAIL: $*"; exit 1; }
date() {
  case "$1 $2" in
    '-u +%s') echo 100 ;;
    '-u +%Y%m%dT%H%M%SZ') echo "$test_stamp" ;;
    *) return 1 ;;
  esac
}
systemctl() {
  case "$1" in
    show) echo "${test_keeper_state:-inactive}" ;;
    restart) [ "$2" = wg-quick@wg-marque ] ;;
    *) return 1 ;;
  esac
}
wg() {
  local peer
  peer="$(sed -n 's/^PublicKey = //p' "$test_root/wireguard/wg-marque.conf")"
  printf '%s %s\n' "$peer" "${test_handshake:-101}"
}
ufw() {
  case "$1" in
    status) echo 'Status: active' ;;
    insert|prepend) printf '%s\n' "$*" >> "$test_root/firewall-changes" ;;
    *) return 1 ;;
  esac
}
sleep() { :; }
as_user() {
  [ "$1" = signer-keeper ] && [ "$3" = "$OPT/current/ops/signer/db-check.mjs" ] || return 1
  local current
  current="$(cat)"
  [[ "$current" = "DATABASE_URL=test-for-$test_database" ]]
}
STUB

umask 077
touch "$work/etc/setup-complete"
old_key="$(printf '%043d=' 1)"
new_key="$(printf '%043d=' 2)"
printf 'PublicKey = %s\nEndpoint = 192.0.2.1:51820\n' "$old_key" > "$work/wireguard/wg-marque.conf"
printf 'DATABASE_URL=test-for-old\n' > "$work/etc/keeper.env"
printf 'DATABASE_URL=test-for-new\n' > "$work/etc/relink/keeper.env"
printf 'peer_host 203.0.113.1\npeer_port 51820\npeer_key %s\nblock_ssh_from 203.0.113.1\n' "$new_key" > "$work/network.conf"
export test_stamp=20261202T101010Z test_database=new
unset SSH_CONNECTION
run() { bash "$work/relink.sh" "$@"; }
refuses() {
  local reason="$1" output
  shift
  if output="$(run "$@" 2>&1)"; then
    printf 'Expected refusal: %s\n' "$reason" >&2
    return 1
  fi
  grep -F "$reason" <<<"$output"
}
assert_pair() {
  grep -qxF "PublicKey = $1" "$work/wireguard/wg-marque.conf"
  grep -qxF "DATABASE_URL=test-for-$2" "$work/etc/keeper.env"
}

sed 's/51820/65536/' "$work/network.conf" > "$work/bad.conf"
refuses 'one valid peer_port' switch "$work/bad.conf"
test_keeper_state=active refuses 'stop the keeper' switch "$work/network.conf"
test ! -e "$work/firewall-changes"
assert_pair "$old_key" old
test_handshake=99 refuses 'no fresh handshake' switch "$work/network.conf"
assert_pair "$old_key" old
test -f "$work/etc/relink/keeper.env"

export test_stamp=20261202T101011Z
run switch "$work/network.conf"
assert_pair "$new_key" new
test ! -e "$work/etc/relink/keeper.env"
test -f "$work/etc/relink/keeper.env.used-$test_stamp"

switch_stamp="$test_stamp"
export test_stamp=20261202T101012Z
refuses 'use the timestamp' back '../bad'
refuses 'missing or is not private' back 20261202T000000Z
firewall_before="$(sha256sum "$work/firewall-changes")"
refuses 'selected database did not accept' back "$switch_stamp"
assert_pair "$new_key" new
test "$firewall_before" = "$(sha256sum "$work/firewall-changes")"

export test_stamp=20261202T101013Z test_database=old
run back "$switch_stamp"
assert_pair "$old_key" old
test "$firewall_before" = "$(sha256sum "$work/firewall-changes")"
test -f "$work/etc/keeper.env.old-$switch_stamp"
fake_password="$(printf '%048d' 1)"
printf 'DATABASE_URL=postgres://signer_keeper:%s@10.77.0.1:5433/marque_trial\n' "$fake_password" > "$work/etc/relink/keeper.env.used-$switch_stamp"
run reuse "$switch_stamp" marque_final
grep -qxF "DATABASE_URL=postgres://signer_keeper:$fake_password@10.77.0.1:5433/marque_final" "$work/etc/relink/keeper.env"
assert_pair "$old_key" old
echo 'PASS: relink switch and back, stale handshake, database refusal and recovery, stopped keeper and retained SSH blocks'
