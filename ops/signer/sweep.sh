#!/usr/bin/env bash
# Run as root on the signing host:
#   bash sweep.sh            checks every row in sweeps.approved. A dry run: nothing is sent.
#   bash sweep.sh --send ID  sends that one row, once. Only after the founder has approved it as a mainnet transaction.
# /etc/marque-signer/sweeps.approved is owned by root with mode 644. One "ID KEY ASSET AMOUNT_RAW" line per row.
# A row cannot choose a destination. An old wallet can pay only the new wallet of the same name in addresses.txt, which
# the key command wrote.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"
U=signer-retiring S="$VAR/retiring" F="$ETC/sweeps.approved" A="$ETC/addresses.txt"
case "$#:${1:-}" in 0:) SEND="" ;; 2:--send) SEND="$2"; [[ "$SEND" =~ ^[A-Z0-9-]{1,20}$ ]] || die "that is not a row ID" ;; *) die "usage: sweep.sh [--send ID]" ;; esac
for f in "$F" "$A"; do [ "$(stat -c '%U %a' "$f" 2>/dev/null)" = "root 644" ] || die "$f is missing, or not owned by root with mode 644"; done
dumps_off || die "crash dumps are on, so nothing was checked or sent"
exec 9>"$ETC/.sweep.lock"; flock -n 9 || die "another sweep is in progress"
install -d -m 700 -o "$U" -g "$U" "$S/sweeps"
RPCS="$(sed -n 's/^BSC_RPC_URLS=//p' "$ETC/common.env")"
rows="$(grep -vE '^\s*(#|$)' "$F")" || die "there are no approved rows"
[ -z "$(awk '{print $1}' <<<"$rows" | sort | uniq -d)" ] || die "a row ID is used twice"
n=0; bad=0; found=0
while read -r id old asset amount extra; do
  [ -z "$extra" ] && [[ "$id" =~ ^[A-Z0-9-]{1,20}$ && "$old" =~ ^[a-z][a-z0-9-]{1,40}$ && "$amount" =~ ^[1-9][0-9]{0,27}$ ]] || die "row $id is not valid; nothing was sent"
  [ "$(awk -v k="$old" '$1==k' "$A" | wc -l)" = 1 ] || die "row $id: $old has no new address, or more than one; nothing was sent"
  to="$(awk -v k="$old" '$1==k{print $2}' "$A")"
  [ "$(stat -c '%U %a' "$S/keys/$old" 2>/dev/null)" = "$U 700" ] || die "row $id: there is no old key called $old; nothing was sent"
  n=$((n+1)); st="$S/sweeps/$id"
  if [ -n "$SEND" ] && [ "$id" != "$SEND" ]; then continue; fi
  [ "$id" = "$SEND" ] && found=1
  if [ -e "$st" ]; then echo "  $id: already used"; [ -z "$SEND" ] || bad=1; continue; fi
  out="$(as_user "$U" env BSC_RPC_URLS="$RPCS" "$NODE" --disable-warning=ExperimentalWarning "$OPT/current/ops/signer/sweep.mjs" "$S/keys/$old" "$to" "$asset" "$amount" ${SEND:+"$st"} </dev/null)" || true
  sed "s/^/  $id: /" <<<"$out"
  case "$(tail -1 <<<"$out")" in 'DONE: '*) [ -n "$SEND" ] || bad=1 ;; 'DRY RUN: '*) [ -z "$SEND" ] || bad=1 ;; *) bad=1 ;; esac
done <<<"$rows"
[ -z "$SEND" ] || [ "$found" = 1 ] || die "there is no approved row called $SEND; nothing was sent"
[ "$bad" = 0 ] || die "see the line above. If a row says it was used, don't retry it; check the chain first"
if [ -n "$SEND" ]; then echo "PASS: row $SEND was sent"; else echo "PASS: $n rows checked. Nothing was sent."; fi
