#!/usr/bin/env bash
# On the source server, write a pair of encrypted dumps for the move. No backup retention is run.
# Usage: bash backup-for-transfer.sh MAIN_DB CHARTERS_DB RECIPIENT_FILE NEW_DIRECTORY
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
die() { echo "FAIL: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] && [ "$#" = 4 ] || die "run as root with the two database names, recipient file and new output directory"
main="$1" charters="$2" recipients="$3" out="$4"
for name in "$main" "$charters"; do
  [[ "$name" =~ ^[a-z][a-z0-9_]{0,62}$ && "$name" != postgres ]] || die "invalid application database name"
done
[ "$main" != "$charters" ] || die "the two databases must be different"
[[ "$out" = /* && ! -e "$out" && ! -L "$out" ]] || die "give a new absolute output directory"
[ -f "$recipients" ] && [ ! -L "$recipients" ] || die "the recipient file is missing"
mapfile -t keys < "$recipients"
[ "${#keys[@]}" -ge 2 ] || die "use the founder and the transfer public recipients"
declare -A seen=()
for key in "${keys[@]}"; do
  [[ "$key" =~ ^age1[02-9ac-hj-np-z]{58}$ ]] || die "invalid public recipient"
  [ -z "${seen[$key]:-}" ] || die "a public recipient was listed twice"
  seen["$key"]=1
done
args=()
for key in "${keys[@]}"; do args+=(-r "$key"); done
for program in age gzip pg_dump runuser sha256sum; do
  command -v "$program" >/dev/null || die "missing $program"
done

exec 9>/root/.marque/backup.lock
flock -n 9 || die "another backup is running"
mkdir -m 700 -- "$out"
trap 'echo "FAIL: the transfer copy is incomplete. Keep it private and use a new directory for the next run." >&2' ERR
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dump() {
  (
    cd /
    runuser -u postgres -- env -i PATH="$PATH" LC_ALL=C pg_dump --no-password --no-owner --no-privileges --dbname="$1"
  ) | gzip -9 | age "${args[@]}" -o "$out/$2.partial"
  mv -T -- "$out/$2.partial" "$out/$2"
}
dump "$main" "marque-$stamp.sql.gz.age"
dump "$charters" "charters-$stamp.sql.gz.age"
(
  cd "$out"
  sha256sum -- "marque-$stamp.sql.gz.age" "charters-$stamp.sql.gz.age" > SHA256SUMS.partial
  mv -T -- SHA256SUMS.partial SHA256SUMS
)
echo "PASS: both transfer backups are encrypted. Verify SHA256SUMS on the receiving server."
