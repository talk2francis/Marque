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
mkdir -p "$W/none" "$W/two" "$W/broken" "$W/secret"
cp "$IN"/*.sql.gz "$W/two/"; cp "$IN"/marque-*.sql.gz "$W/two/marque-second.sql.gz"
cp "$IN"/charters-*.sql.gz "$W/broken/"; echo "not a backup" > "$W/broken/marque-broken.sql.gz"
printf 'DATABASE_URL=postgresql://marque:x@127.0.0.1/marque\nWALLET_PASSWORD=x\n' > "$W/secret/wallet.env"
printf 'MARQUE_TESTNET_PK=0x1\n' > "$W/secret/key.env"
printf 'NODE_ENV=production\n' > "$W/secret/public.env"

refuse "needs the full 40-character commit ID" --drill --in "$IN" --commit main --ci-test
refuse "must hold exactly one marque-*.sql.gz" --drill --in "$W/none" --commit "$COMMIT" --ci-test
refuse "must hold exactly one marque-*.sql.gz" --drill --in "$W/two" --commit "$COMMIT" --ci-test
refuse "is damaged or was not decrypted" --drill --in "$W/broken" --commit "$COMMIT" --ci-test
refuse "never the live site" --drill --in "$IN" --commit "$COMMIT" --host marque.trade --ci-test
refuse "a drill makes its own settings" --drill --in "$IN" --commit "$COMMIT" --settings "$W/secret/key.env" --ci-test
refuse "--rebuild needs --settings FILE" --rebuild --in "$IN" --commit "$COMMIT" --ci-test
refuse "which never go on this server: WALLET_PASSWORD" --rebuild --in "$IN" --commit "$COMMIT" --settings "$W/secret/wallet.env" --ci-test
refuse "which never go on this server: MARQUE_TESTNET_PK" --rebuild --in "$IN" --commit "$COMMIT" --settings "$W/secret/key.env" --ci-test
refuse "must hold exactly one marque-*.dump" --rebuild --in "$IN" --commit "$COMMIT" --settings "$W/secret/public.env" --ci-test
[ "$bad" = 0 ] && echo "PASS: every bad input was refused, and nothing changed" || { echo "FAIL"; exit 1; }
