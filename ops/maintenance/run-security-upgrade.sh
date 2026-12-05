#!/usr/bin/env bash
set -Eeuo pipefail
if /usr/bin/flock -n -E 75 /run/lock/marque-upgrade-backup.lock /usr/lib/apt/apt.systemd.daily install; then
  exit 0
else
  status=$?
  if [[ $status = 75 ]]; then
    echo 'WARNING: daily security upgrade deferred. Check the Marque backup lock, then retry in the approved maintenance window.' >&2
  fi
  exit "$status"
fi
