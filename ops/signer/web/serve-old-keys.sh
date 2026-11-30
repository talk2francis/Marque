#!/usr/bin/env bash
# Run on the web server:   serve-old-keys.sh start FILE | stop
# Offers one encrypted file to the signing host only, through the private link, for up to one hour. Nothing else is served.
set -euo pipefail
U=marque-old-keys; RULE=(allow in on wg-marque from 10.77.0.2 to 10.77.0.1 port 5434 proto tcp)
case "${1:-}" in
  start)
    F="$(readlink -f "${2:?give the encrypted file}")"; [ -f "$F" ] && [ "$(head -c 21 "$F")" = "age-encryption.org/v1" ] || { echo "FAIL: not an age-encrypted file"; exit 1; }
    systemctl is-active -q "$U" && { echo "FAIL: already running"; exit 1; }
    ufw insert 1 "${RULE[@]}" >/dev/null
    systemd-run --quiet --collect --unit="$U" -p DynamicUser=yes -p LoadCredential="old-keys.age:$F" -p RuntimeMaxSec=3600 \
      -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p NoNewPrivileges=yes -p RestrictAddressFamilies=AF_INET \
      /bin/sh -c 'exec /usr/bin/python3 -I -m http.server 5434 --bind 10.77.0.1 --directory "$CREDENTIALS_DIRECTORY"'
    sleep 1; systemctl is-active -q "$U" && echo "PASS: the encrypted file is ready for the signing host for up to one hour" || { ufw delete "${RULE[@]}" >/dev/null; echo "FAIL: it did not start"; exit 1; } ;;
  stop)
    systemctl stop "$U" 2>/dev/null || true; ufw delete "${RULE[@]}" >/dev/null 2>&1 || true
    [ -z "$(ss -tlnH 'sport = :5434')" ] && ! ufw status | grep -q '5434' && echo "PASS: stopped, and its firewall rule is gone" || { echo "FAIL: check it by hand"; exit 1; } ;;
  *) echo "usage: serve-old-keys.sh start FILE | stop"; exit 1 ;;
esac
