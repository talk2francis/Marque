#!/bin/bash -p
# Only for the two dedicated Testnet Charter services on Server 02.
set -Eeuo pipefail
cd /
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
unset LD_PRELOAD LD_LIBRARY_PATH BASH_ENV ENV NODE_OPTIONS NODE_PATH
case "${1:-}" in
  watch) role=watch; worker=charters.ts ;;
  keys) role=keys; worker=charters-keys.ts ;;
  *) echo 'FAIL: unknown Charter service'; exit 1 ;;
esac
[[ "$#" = 1 && "$(id -un)" = "signer-charter-$role" ]] ||
  { echo 'FAIL: wrong account for the Charter service'; exit 1; }
[[ "${CHARTERS_CUTOVER_BLOCK:-}" =~ ^[1-9][0-9]{0,17}$ ]] ||
  { echo 'FAIL: the approved Testnet cutover block is required'; exit 1; }
[[ -z "${DATABASE_URL:-}" && "${CHARTERS_DATABASE_URL:-}" =~ ^postgres(ql)?://signer_charter_${role}:[A-Za-z0-9_-]{40,}@10\.77\.0\.1:5433/[a-z][a-z0-9_]{0,62}$ ]] ||
  { echo 'FAIL: the dedicated Charter database login is required'; exit 1; }
[[ "${CHARTERS_SESSION_MASTER:-}" =~ ^0x[0-9a-f]{64}$ ]] ||
  { echo 'FAIL: the staged Charter session master is required'; exit 1; }

opt=/opt/marque-signer
release="$(readlink -f "$opt/current")"
[[ "$release" = "$opt/releases/"* && "$(cat "$release/.complete")" = "${release##*/}" ]] ||
  { echo 'FAIL: the approved Charter release is missing'; exit 1; }
export CHARTERS_S02_TESTNET=1 CHARTERS_CHAINS=97 CHARTERS_KEYS_IN_WORKER=0 CHARTERS_V2=1
export CHARTERS_DIR="/var/lib/marque-signer/charters-testnet/$role"
export TSX_TSCONFIG_PATH="$release/apps/worker/tsconfig.json" MARQUE_ROOT="$release"
exec "$opt/node/bin/node" --import "file://$release/node_modules/tsx/dist/loader.mjs" "$release/apps/worker/src/$worker"
