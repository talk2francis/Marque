#!/usr/bin/env bash
# Read-only report for the operator's next controlled maintenance window.
set -Eeuo pipefail
cd /
/usr/sbin/needrestart -b -r l | awk '
  $1=="NEEDRESTART-SVC:" && $2 ~ /^(systemd-(networkd(-wait-online)?|resolved)|wg-quick@wg-marque|marque-db-link)\.service$/ {print "Pending controlled restart", $2; found++}
  END { if (!found) print "No deferred network or proxy restart is currently reported" }'
if [[ -f /run/reboot-required ]]; then echo 'The OS reports a pending reboot.'; fi
