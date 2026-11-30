#!/bin/bash -p
# Starts one seller, as its own service user:   run-seller.sh KEY
# The path must be the real release folder. A seller starts only when its file is the program Node was given, and
# Node resolves links first, so a path through "current" would make it exit at once without an error.
set -euo pipefail
OPT=/opt/marque-signer
[ $# = 1 ] && [[ "$1" =~ ^[a-z]+$ ]] || { echo "FAIL: give one seller key"; exit 1; }
R="$(readlink -f "$OPT/current")"
case "$R" in "$OPT"/releases/*) ;; *) echo "FAIL: the current version is not in the releases folder"; exit 1 ;; esac
export TSX_TSCONFIG_PATH="$R/agents/$1/tsconfig.json"
exec "$OPT/node/bin/node" --import "file://$R/node_modules/tsx/dist/loader.mjs" "$R/agents/$1/src/unifiedMain.ts"
