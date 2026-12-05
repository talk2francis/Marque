#!/usr/bin/env bash
# Nightly Postgres backup (P11 item 3).
#
# Dumps the marque database, gzips it, writes it to a SECOND location on disk,
# rotates to 7 days, and — if MARQUE_BACKUP_REMOTE is set (an rclone remote:path)
# — pushes it offsite. A single-disk VPS has no true offsite by itself; that
# env var is the hook, and RUNBOOK.md says what to point it at.
set -euo pipefail
umask 077
# If the scheduled upgrade runs unusually long, wait or fail visibly before a dump.
exec 8>/run/lock/marque-upgrade-backup.lock
flock -w 1800 8 || { echo "Backup could not acquire the security-upgrade lock within 30 minutes" >&2; exit 1; }
exec 9>/root/.marque/backup.lock
flock -n 9 || { echo "A backup is already running"; exit 1; }

set -a; . /root/.marque/secrets.env; set +a
if [ -f /root/.marque/backup.env ]; then
  set -a; . /root/.marque/backup.env; set +a
fi

PRIMARY="/root/marque-backups"
SECONDARY="/var/backups/marque"
KEEP_DAYS=7
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="marque-${STAMP}.sql.gz"
BACKUP_NAMES=("$NAME")

mkdir -p "$PRIMARY" "$SECONDARY"

# --- dump (custom format would be smaller, but plain SQL is trivially inspectable
#     and restores with psql on any box; the restore test relies on that).
node /root/marque/ops/pg-command.mjs pg_dump --no-owner --no-privileges \
  | gzip -9 > "${PRIMARY}/${NAME}.partial"
mv "${PRIMARY}/${NAME}.partial" "${PRIMARY}/${NAME}"
cp "${PRIMARY}/${NAME}" "${SECONDARY}/${NAME}"

SIZE="$(du -h "${PRIMARY}/${NAME}" | cut -f1)"
echo "$(date -u +%FT%TZ) backup ${NAME} (${SIZE}) -> ${PRIMARY}, ${SECONDARY}"

# Charters keeps its index and first-party samples in its own database when CHARTERS_DATABASE_URL names one
# (AGENTS.md invariant 12: measurements are backed up nightly). Same two locations, same 7 days.
if [ -n "${CHARTERS_DATABASE_URL:-}" ] && [ "${CHARTERS_DATABASE_URL}" != "${DATABASE_URL:-}" ]; then
  CNAME="charters-${STAMP}.sql.gz"
  # Opt in only after the owner approves exporting this additional database.
  if [ "${MARQUE_CHARTERS_OFFSITE:-0}" = 1 ]; then BACKUP_NAMES+=("$CNAME"); fi
  DATABASE_URL="$CHARTERS_DATABASE_URL" node /root/marque/ops/pg-command.mjs pg_dump --no-owner --no-privileges \
    | gzip -9 > "${PRIMARY}/${CNAME}.partial"
  mv "${PRIMARY}/${CNAME}.partial" "${PRIMARY}/${CNAME}"
  cp "${PRIMARY}/${CNAME}" "${SECONDARY}/${CNAME}"
  find "$PRIMARY" "$SECONDARY" -maxdepth 1 -name 'charters-*.sql.gz' -mtime +"$KEEP_DAYS" -delete
  echo "$(date -u +%FT%TZ) backup ${CNAME} -> ${PRIMARY}, ${SECONDARY}"
fi

# Record local success independently of the offsite result.
echo "${STAMP}" > "${PRIMARY}/LATEST"

# Offsite copies are always encrypted. Never silently skip a configured remote.
if [ -n "${MARQUE_BACKUP_REMOTE:-}" ]; then
  command -v rclone >/dev/null
  command -v age >/dev/null
  : "${MARQUE_BACKUP_RECIPIENT:?Set the age public recipient in backup.env}"
  for BACKUP_NAME in "${BACKUP_NAMES[@]}"; do
    age -r "$MARQUE_BACKUP_RECIPIENT" -o "${PRIMARY}/${BACKUP_NAME}.age.partial" "${PRIMARY}/${BACKUP_NAME}"
    mv "${PRIMARY}/${BACKUP_NAME}.age.partial" "${PRIMARY}/${BACKUP_NAME}.age"
    rclone --config /root/.marque/rclone.conf copyto "${PRIMARY}/${BACKUP_NAME}.age" "${MARQUE_BACKUP_REMOTE}/${BACKUP_NAME}.age"
    rclone --config /root/.marque/rclone.conf check "${PRIMARY}" "${MARQUE_BACKUP_REMOTE}" --include "/${BACKUP_NAME}.age" --one-way
  done
  echo "${STAMP}" > "${PRIMARY}/OFFSITE_MARKETPLACE_LATEST"
  if [ -z "${CNAME:-}" ] || [ "${MARQUE_CHARTERS_OFFSITE:-0}" = 1 ]; then
    echo "${STAMP}" > "${PRIMARY}/OFFSITE_LATEST"
  else
    echo "Charters offsite upload is awaiting owner opt-in; local Charters copies completed" >&2
  fi
  echo "$(date -u +%FT%TZ) configured encrypted offsite copies verified"
  # Remote retention (ops/backup-retention.mjs): 14 daily, 8 weekly, every month start kept forever.
  # Runs only after tonight's upload verified; a retention problem never fails the backup.
  if [ "${MARQUE_BACKUP_RETENTION:-1}" = 1 ]; then
    node /root/marque/ops/backup-retention.mjs --remote "$MARQUE_BACKUP_REMOTE" --config /root/.marque/rclone.conf --apply \
      || echo "$(date -u +%FT%TZ) WARNING: offsite retention did not run; copies are kept" >&2
  fi
else
  echo "$(date -u +%FT%TZ) WARNING: offsite backup is not configured" >&2
fi

# --- rotate
find "$PRIMARY"   -name 'marque-*.sql.gz' -mtime +${KEEP_DAYS} -delete
# The encrypted copies made for the offsite upload rotate locally too (the Drive copies stay).
find "$PRIMARY" -maxdepth 1 \( -name 'marque-*.sql.gz.age' -o -name 'charters-*.sql.gz.age' \) -mtime +${KEEP_DAYS} -delete
find "$SECONDARY" -name 'marque-*.sql.gz' -mtime +${KEEP_DAYS} -delete

# --- record the latest for the health monitor / status page to read
echo "${STAMP}" > "${PRIMARY}/LATEST"
