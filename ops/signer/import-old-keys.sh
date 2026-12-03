#!/usr/bin/env bash
# Run as root on the signing host, after the web server has lost its access:   bash import-old-keys.sh
# Downloads the encrypted old keys through the private link. Opens them as signer-retiring with a key used for nothing
# else, in a folder only that user and root can read. No service uses that folder. Every key must open and match
# old-keys.expected exactly. Prints only names and public addresses, then deletes the encrypted copy.
set -Eeuo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd /
. "$HERE/lib.sh"
[ $# = 0 ] || die "this command takes no options"
U=signer-retiring S="$VAR/retiring" IN="$VAR/retiring/incoming.age" NEW="$VAR/retiring/keys.new" X="$ETC/old-keys.expected"
[ -s "$S/age.key" ] && [ "$(stat -c '%U %a' "$S/age.key")" = "$U 400" ] && [ "$(stat -c '%U %a' "$S")" = "$U 700" ] || die "run setup.sh first: the store or its key is missing, or has the wrong owner or mode"
[ ! -e "$S/keys" ] || die "the old keys were already imported; nothing was changed"
[ ! -e "$IN" ] && [ ! -e "$NEW" ] || die "files are left over from an earlier import; remove them by hand and try again"
r() { as_user "$U" "$@"; }
undo() { rm -rf -- "$IN" "$NEW"; }
trap 'trap - ERR INT TERM HUP; undo; echo "FAIL: stopped; nothing was imported"; exit 1' ERR INT TERM HUP
fail() { trap - ERR; undo; die "$1; nothing was imported"; }
r curl -q --noproxy '*' -fsS -m 30 --max-filesize 1000000 -o "$IN" http://10.77.0.1:5434/old-keys.age || fail "the encrypted file could not be downloaded through the private link"
chmod 400 "$IN"
# Check every name before writing anything: plain files with exactly these names, and nothing else.
L="$(r bash -o pipefail -c 'age -d -i "$1" "$2" | tar -tv' _ "$S/age.key" "$IN" | awk '{print substr($1,1,1), $NF}')" || fail "the file did not open"
[ -n "$L" ] && ! grep -qvE '^- ([a-z][a-z0-9-]{1,40}/(\.env\.local|wallets/0x[0-9a-f]{40}\.json)|charters-session-master/secret)$' <<<"$L" || fail "the file holds something unexpected"
[ -z "$(sort <<<"$L" | uniq -d)" ] || fail "the file holds the same name twice"
r mkdir -m 700 "$NEW"
r bash -o pipefail -c 'umask 077; age -d -i "$1" "$2" | tar -x -C "$3" --no-same-permissions --no-same-owner --keep-old-files' _ "$S/age.key" "$IN" "$NEW" || fail "the file did not unpack"
r find "$NEW" -type f -exec chmod 400 {} +
n=0; got=""
while read -r d; do
  name="$(basename "$d")"; n=$((n+1))
  if [ "$name" = charters-session-master ]; then
    r grep -qxE '0x[0-9a-fA-F]{64}' "$d/secret" && [ "$(r find "$d" -type f | wc -l)" = 1 ] || fail "the Charter session master is not in the expected form"
    a=secret; echo "  $name: in the expected form"
  else
    [ "$(r find "$d" -type f | wc -l)" = 2 ] || fail "$name does not hold exactly one key and one password"
    a="$(r "$NODE" "$OPT/current/ops/signer/open-key.mjs" "$d" 2>/dev/null)" || fail "$name did not open"
    echo "  $name $a: opened"
  fi
  got+="$name ${a,,}"$'\n'
done < <(r find "$NEW" -mindepth 1 -maxdepth 1 -type d | sort)
want="$(grep -vE '^\s*(#|$)' "$X" | tr 'A-Z' 'a-z' | sort)"
[ "$n" -gt 0 ] && [ "$(printf '%s' "$got" | sort)" = "$want" ] || fail "the keys are not exactly the ones in old-keys.expected"
r mv "$NEW" "$S/keys"
trap - ERR INT TERM HUP
rm -f -- "$IN"; [ ! -e "$IN" ] || die "the keys were imported, but this server's encrypted copy is still there; remove $IN by hand"
echo "PASS: $n old keys are in the separate store, and this server's encrypted copy is deleted. No service uses them."
