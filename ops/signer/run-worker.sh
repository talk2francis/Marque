#!/bin/bash -p
# Starts one worker from the approved release, as its own service user:   run-worker.sh NAME
set -euo pipefail
OPT=/opt/marque-signer
case "${1:-}" in keeper) FILE=apps/worker/src/keeper.ts ;; *) echo "FAIL: unknown worker"; exit 1 ;; esac
R="$(readlink -f "$OPT/current")"
case "$R" in "$OPT"/releases/*) ;; *) echo "FAIL: the current version is not in the releases folder"; exit 1 ;; esac
export TSX_TSCONFIG_PATH="$R/apps/worker/tsconfig.json" MARQUE_ROOT="$R"
exec "$OPT/node/bin/node" --import "file://$R/node_modules/tsx/dist/loader.mjs" "$R/$FILE"
