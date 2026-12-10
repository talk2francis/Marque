#!/usr/bin/env bash
# CI test: each bad input must be refused, for the right reason, before anything on the server changes.
# Run as root on a new Ubuntu 24.04 machine, before the real run:   bash test-refusals.sh GOOD_DIR COMMIT WORK_DIR
set -uo pipefail
IN="$1"; COMMIT="$2"; W="$3"; S="$(dirname "$(readlink -f "$0")")/restore-new-host.sh"; bad=0
refuse() { # refuse "expected words" arguments...
  local want="$1" out; shift
  if out="$(bash "$S" "$@" 2>&1)"; then echo "NOT REFUSED: $*"; bad=1
  elif ! grep -qF -- "$want" <<<"$out"; then echo "REFUSED FOR ANOTHER REASON: $* -> $(tail -2 <<<"$out")"; bad=1
  else echo "refused: $want"; fi
  if [ -e /root/marque ] || [ -e /root/.marque ] || [ -e /root/restore ]; then echo "A refused run changed the server"; bad=1; fi
}
install -d -m 700 \
  "$W/none" "$W/two" "$W/broken" "$W/secret" \
  "$W/dir-open" "$W/link-valid" "$W/link-broken" "$W/fifo" \
  "$W/file-owner" "$W/file-group" "$W/file-other" "$W/file-unreadable" "$W/missing-charters"
install -d -m 700 -o nobody "$W/dir-owner"
install -m 600 "$IN"/*.sql.gz "$W/two/"; install -m 600 "$IN"/marque-*.sql.gz "$W/two/marque-second.sql.gz"
install -m 600 "$IN"/charters-*.sql.gz "$W/broken/"; printf 'not a backup\n' > "$W/broken/marque-broken.sql.gz"; chmod 600 "$W/broken/marque-broken.sql.gz"
ln -s "$IN" "$W/dir-link"
install -m 600 "$IN"/*.sql.gz "$W/dir-owner/"
install -m 600 "$IN"/*.sql.gz "$W/dir-open/"; chmod 755 "$W/dir-open"
install -m 600 "$IN"/charters-*.sql.gz "$W/link-valid/"; ln -s "$IN"/marque-*.sql.gz "$W/link-valid/marque-20260101T000000Z.sql.gz"
install -m 600 "$IN"/charters-*.sql.gz "$W/link-broken/"; ln -s /nonexistent-marque.sql.gz "$W/link-broken/marque-20260101T000000Z.sql.gz"
install -m 600 "$IN"/charters-*.sql.gz "$W/fifo/"; mkfifo -m 600 "$W/fifo/marque-20260101T000000Z.sql.gz"
install -m 600 "$IN"/charters-*.sql.gz "$W/file-owner/"; install -m 600 -o nobody "$IN"/marque-*.sql.gz "$W/file-owner/"
install -m 600 "$IN"/charters-*.sql.gz "$W/file-group/"; install -m 640 "$IN"/marque-*.sql.gz "$W/file-group/"
install -m 600 "$IN"/charters-*.sql.gz "$W/file-other/"; install -m 644 "$IN"/marque-*.sql.gz "$W/file-other/"
install -m 600 "$IN"/charters-*.sql.gz "$W/file-unreadable/"; install -m 000 "$IN"/marque-*.sql.gz "$W/file-unreadable/"
install -m 600 "$IN"/marque-*.sql.gz "$W/missing-charters/"
printf 'DATABASE_URL=postgresql://marque:x@127.0.0.1/marque\nWALLET_PASSWORD=x\n' > "$W/secret/wallet.env"
printf 'MARQUE_TESTNET_PK=0x1\n' > "$W/secret/key.env"
printf 'NODE_ENV=production\n' > "$W/secret/public.env"

refuse "needs the full 40-character commit ID" --drill --in "$IN" --commit main --ci-test
refuse "must hold exactly one marque-*.sql.gz" --drill --in "$W/none" --commit "$COMMIT" --ci-test
refuse "must hold exactly one charters-*.sql.gz" --drill --in "$W/missing-charters" --commit "$COMMIT" --ci-test
refuse "must hold exactly one marque-*.sql.gz" --drill --in "$W/two" --commit "$COMMIT" --ci-test
refuse "must be a real directory, not a link" --drill --in "$W/dir-link" --commit "$COMMIT" --ci-test
refuse "must be a real directory, not a link" --drill --in "$W/dir-link/" --commit "$COMMIT" --ci-test
refuse "must be owned by root" --drill --in "$W/dir-owner" --commit "$COMMIT" --ci-test
refuse "must not be accessible to group or other users" --drill --in "$W/dir-open" --commit "$COMMIT" --ci-test
refuse "must not be a link" --drill --in "$W/link-valid" --commit "$COMMIT" --ci-test
refuse "must not be a link" --drill --in "$W/link-broken" --commit "$COMMIT" --ci-test
refuse "must be a regular file" --drill --in "$W/fifo" --commit "$COMMIT" --ci-test
refuse "must be owned by root" --drill --in "$W/file-owner" --commit "$COMMIT" --ci-test
refuse "must not be readable or writable by group or other users" --drill --in "$W/file-group" --commit "$COMMIT" --ci-test
refuse "must not be readable or writable by group or other users" --drill --in "$W/file-other" --commit "$COMMIT" --ci-test
refuse "must be readable by root" --drill --in "$W/file-unreadable" --commit "$COMMIT" --ci-test
refuse "is damaged or was not decrypted" --drill --in "$W/broken" --commit "$COMMIT" --ci-test
refuse "never the live site" --drill --in "$IN" --commit "$COMMIT" --host marque.trade --ci-test
refuse "a drill makes its own settings" --drill --in "$IN" --commit "$COMMIT" --settings "$W/secret/key.env" --ci-test
refuse "--rebuild needs --settings FILE" --rebuild --in "$IN" --commit "$COMMIT" --ci-test
refuse "which never go on this server: WALLET_PASSWORD" --rebuild --in "$IN" --commit "$COMMIT" --settings "$W/secret/wallet.env" --ci-test
refuse "which never go on this server: MARQUE_TESTNET_PK" --rebuild --in "$IN" --commit "$COMMIT" --settings "$W/secret/key.env" --ci-test
refuse "must hold exactly one marque-*.dump" --rebuild --in "$IN" --commit "$COMMIT" --settings "$W/secret/public.env" --ci-test
[ "$bad" = 0 ] && echo "PASS: every bad input was refused, and nothing changed" || { echo "FAIL"; exit 1; }
