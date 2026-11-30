#!/usr/bin/env bash
# Run as root on the signing host, after the web server has lost its access:   bash import-old-keys.sh FILE
# Opens the encrypted old keys with this host's own SSH key and puts them in a separate store. No service uses that
# store. It prints only each name and public address, and whether that key opened.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"
[ $# = 1 ] && [ -f "$1" ] || die "give one encrypted file"
U=signer-retiring STORE="$VAR/retiring"
[ ! -e "$STORE" ] || die "$STORE already exists; nothing was changed"
id "$U" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir "$VAR/home/$U" --shell /usr/sbin/nologin "$U"
T="$(mktemp -d "$VAR/.import.XXXXXX")"; chmod 700 "$T"
undo() { rm -rf -- "$T"; }
trap 'trap - ERR INT TERM HUP; undo; echo "FAIL: stopped; nothing was imported"; exit 1' ERR INT TERM HUP
# Check every name before writing anything: only NAME/.env.local and NAME/wallets/0xADDRESS.json, as plain files.
age -d -i /etc/ssh/ssh_host_ed25519_key "$1" | tar -tv | awk '{print substr($1,1,1), $NF}' > "$T/list"
grep -qvE '^- [a-z][a-z0-9-]{1,40}/(\.env\.local|wallets/0x[0-9a-f]{40}\.json)$' "$T/list" && { undo; die "the file holds something unexpected"; }
rm -f -- "$T/list"
age -d -i /etc/ssh/ssh_host_ed25519_key "$1" | tar -x -C "$T" --no-same-owner --no-same-permissions
find "$T" -mindepth 1 -type d -exec chmod 700 {} +; find "$T" -type f -exec chmod 400 {} +; chown -R "$U:$U" "$T"
n=0; bad=0
for d in "$T"/*/; do
  name="$(basename "$d")"; n=$((n+1))
  if a="$(as_user "$U" "$NODE" "$OPT/current/ops/signer/open-key.mjs" "${d%/}" 2>/dev/null)"; then echo "  $name $a: opened"; else echo "  $name: DID NOT OPEN"; bad=1; fi
done
[ "$n" -gt 0 ] && [ "$bad" = 0 ] || { trap - ERR; undo; die "some keys did not open; nothing was imported"; }
mv "$T" "$STORE"
trap - ERR INT TERM HUP
echo "PASS: $n old keys are in the separate store. No service uses them."
