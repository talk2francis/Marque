#!/usr/bin/env bash
# Restores Marque's public website on a new Ubuntu 24.04 server. Run as root. It deletes nothing.
# RESTORE_GUIDE.md explains every step.
#
#   bash restore-new-host.sh --drill   --in DIR --commit ID [--host drill.marque.trade]
#   bash restore-new-host.sh --rebuild --in DIR --commit ID --settings FILE
#
# DIR holds one decrypted marque and one decrypted charters file. Rebuild uses .dump, drill uses .sql.gz.
# ID is the full ID of a commit on main, and this script must be the copy in that commit.
#
# --drill    needs no Marque secret: it makes its own database password and uses public settings. It serves the site
#            over HTTPS at --host, behind a password, and refuses anything except reading pages.
# --rebuild  uses a new settings file, in which every secret is new. The site answers only on the server itself, so it
#            can be checked before anyone else can reach it. Going live is a separate, reviewed step.
#
# Both start only Postgres, Redis, the edge cache and the website (and, for a drill, the Caddy web server). Neither starts
# a worker, seller, keeper, alert or backup. Both refuse signing keys and wallet passwords. No secret is printed.
# --ci-test is only for the automatic test. It uses a local certificate, accepts a commit that is not on main yet, and
# skips the disk check.
set -euo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
NODE_V=v22.23.2; NODE_SHA=d60acfe00a2932254bb0ad20e01b0d74397a0875595de719654b214f4b03f307
PNPM_V=9.15.9;   PNPM_SHA=cf86a7ad764406395d4286a6d09d730711720acc6d93e9dce9ac7ac4dc4a28a7
CADDY_V=2.11.4;  CADDY_SHA=527fbf917c39189a1e3b31d34fa955601680b2d5c8055d2a87b8b9588dec7bb9
WORK=/root/restore APP=/root/marque

die() { echo "FAIL: $*"; exit 1; }
trap 'echo "FAIL: stopped at line $LINENO. Nothing was deleted. Use a new server for the next try"' ERR
usage() { sed -n 5,6p "$0" | cut -c3-; exit 64; }

MODE='' IN='' COMMIT='' SETTINGS='' HOST=drill.marque.trade CI=0
while [ $# -gt 0 ]; do
  case "$1" in
    --drill|--rebuild) [ -z "$MODE" ] || usage; MODE="${1#--}"; shift ;;
    --in|--commit|--settings|--host)
      [ $# -ge 2 ] || usage
      case "$1" in --in) IN="$2" ;; --commit) COMMIT="$2" ;; --settings) SETTINGS="$2" ;; --host) HOST="$2" ;; esac
      shift 2 ;;
    --ci-test) CI=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$MODE" ] && [ -n "$IN" ] || usage
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "--commit needs the full 40-character commit ID"
if [ "$MODE" = rebuild ]; then
  [ -d "$IN" ] || usage
  [ -f "$SETTINGS" ] || die "--rebuild needs --settings FILE"
else
  [ -z "$SETTINGS" ] || die "a drill makes its own settings, so do not give it a settings file"
  [[ "$HOST" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] && [ "$HOST" != marque.trade ] && [ "$HOST" != www.marque.trade ] || die "--host must be a drill address, never the live site"
fi

T0=$(date +%s); LAST=$T0
step() { local now; now=$(date +%s); echo "[$(date -u +%FT%TZ)] +$((now - T0))s (this step: $((now - LAST))s) $*"; LAST=$now; }

# 1. Checks. Nothing on the server is changed until they all pass.
[ "$(id -u)" = 0 ] || die "run this as root"
. /etc/os-release
[ "$ID $VERSION_ID" = "ubuntu 24.04" ] || die "this needs Ubuntu 24.04"
[ "$(uname -m)" = x86_64 ] || die "this needs an x86-64 (AMD or Intel) server, not ARM"
for p in "$APP" /root/.marque "$WORK"; do [ ! -e "$p" ] && [ ! -L "$p" ] || die "$p is already here. Use a new server"; done
[ "$(awk '/^MemTotal:/{print int($2/1048576)}' /proc/meminfo)" -ge 7 ] || die "this needs at least 8 GB of memory"
[ "$CI" = 1 ] || [ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -ge 50 ] || die "this needs at least 50 GB of free disk"
if [ -n "$SETTINGS" ]; then
  BAD="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z0-9_]+)=.*/\2/p' "$SETTINGS" | grep -iE '(_PK$|PRIVATE_?KEY|WALLET_PASSWORD|KEYSTORE|MNEMONIC|SEED|SESSION_MASTER)' | paste -sd' ' || true)"
  [ -z "$BAD" ] || die "the settings file names signing keys or wallet passwords, which never go on this server: $BAD"
fi
extension=sql.gz
IN_PATH="$IN"
if [ "$MODE" = drill ]; then
  IN_PATH="${IN%/}"
  [ -n "$IN_PATH" ] || IN_PATH=/
  [ ! -L "$IN_PATH" ] || die "$IN_PATH must be a real directory, not a link"
  [ -d "$IN_PATH" ] || die "$IN_PATH must be an existing directory"
  [ "$(stat -c '%u' "$IN_PATH")" = 0 ] || die "$IN_PATH must be owned by root"
  in_perm="$(stat -c '%a' "$IN_PATH")"
  (( (8#$in_perm & 8#7077) == 0 )) || die "$IN_PATH must not be accessible to group or other users"
  M=("$IN_PATH"/marque-*."$extension"); C=("$IN_PATH"/charters-*."$extension")
  [ "${#M[@]}" = 1 ] && { [ -e "${M[0]}" ] || [ -L "${M[0]}" ]; } || die "$IN_PATH must hold exactly one marque-*.$extension"
  [ "${#C[@]}" = 1 ] && { [ -e "${C[0]}" ] || [ -L "${C[0]}" ]; } || die "$IN_PATH must hold exactly one charters-*.$extension"
else
  extension=dump
  M=("$IN_PATH"/marque-*."$extension"); C=("$IN_PATH"/charters-*."$extension")
  [ "${#M[@]}" = 1 ] && [ -f "${M[0]}" ] || die "$IN_PATH must hold exactly one marque-*.$extension"
  [ "${#C[@]}" = 1 ] && [ -f "${C[0]}" ] || die "$IN_PATH must hold exactly one charters-*.$extension"
fi
MAIN="${M[0]}"; CHARTERS="${C[0]}"
for f in "$MAIN" "$CHARTERS"; do
  if [ "$MODE" = drill ]; then
    [ ! -L "$f" ] || die "$(basename "$f") must not be a link"
    [ -f "$f" ] || die "$(basename "$f") must be a regular file"
    [ "$(stat -c '%u' "$f")" = 0 ] || die "$(basename "$f") must be owned by root"
    f_perm="$(stat -c '%a' "$f")"
    (( (8#$f_perm & 8#0400) != 0 )) || die "$(basename "$f") must be readable by root"
    (( (8#$f_perm & 8#7077) == 0 )) || die "$(basename "$f") must not be readable or writable by group or other users"
    gzip -t "$f" 2>/dev/null || die "$(basename "$f") is damaged or was not decrypted"
  else
    [ ! -L "$f" ] && [ "$(stat -c '%u %a' "$f")" = '0 600' ] &&
      [ "$(head -c 5 "$f")" = PGDMP ] || die "$(basename "$f") must be a private custom-format PostgreSQL archive"
  fi
done
if [ "$MODE" = rebuild ]; then
  [[ "${MAIN##*/}" =~ ^marque-[0-9]{8}T[0-9]{6}Z\.dump$ && "${CHARTERS##*/}" = "charters-${MAIN##*/marque-}" ]] ||
    die "the two archives must have the same backup timestamp"
fi
step "checks passed: $MODE, commit $COMMIT, $(basename "$MAIN"), $(basename "$CHARTERS")"

# 2. Firewall and programs. Every download must match its pinned hash. Downloads are kept in $WORK/downloads.
install -d -m 700 "$WORK" "$WORK/downloads"
apt-get update -qq </dev/null >/dev/null
apt-get install -y -qq postgresql-16 redis-server git curl ca-certificates xz-utils build-essential openssl ufw sudo </dev/null >/dev/null
ufw limit 22/tcp >/dev/null
if [ "$MODE" = drill ]; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi
ufw default deny incoming >/dev/null
ufw --force enable >/dev/null
systemctl enable -q --now postgresql redis-server </dev/null
for port in 5432 6379; do
  L="$(ss -tlnH "sport = :$port" | awk '{print $4}')"
  [ -n "$L" ] || die "nothing is listening on port $port"
  if grep -qvE '^(127\.0\.0\.1|\[::1\]):' <<<"$L"; then die "port $port is open beyond this server"; fi
done
step "installed Postgres, Redis, git and build tools. The firewall is on"

get() { curl -fsSL --proto '=https' -o "$WORK/downloads/$1" "$2"; echo "$3  $WORK/downloads/$1" | sha256sum -c --quiet; }
get node.tar.xz "https://nodejs.org/dist/$NODE_V/node-$NODE_V-linux-x64.tar.xz" "$NODE_SHA"
get pnpm.tgz "https://registry.npmjs.org/pnpm/-/pnpm-$PNPM_V.tgz" "$PNPM_SHA"
tar -xJf "$WORK/downloads/node.tar.xz" -C /usr/local --strip-components=1 --no-same-owner
install -d /usr/local/lib/marque-pnpm
tar -xzf "$WORK/downloads/pnpm.tgz" -C /usr/local/lib/marque-pnpm --strip-components=1 --no-same-owner
chmod 755 /usr/local/lib/marque-pnpm/bin/pnpm.cjs
ln -sfn ../lib/marque-pnpm/bin/pnpm.cjs /usr/local/bin/pnpm
hash -r
if [ "$MODE" = drill ]; then
  get caddy.tar.gz "https://github.com/caddyserver/caddy/releases/download/v$CADDY_V/caddy_${CADDY_V}_linux_amd64.tar.gz" "$CADDY_SHA"
  tar -xzf "$WORK/downloads/caddy.tar.gz" -C /usr/local/bin --no-same-owner caddy
fi
[ "$(/usr/local/bin/node --version)" = "$NODE_V" ] && [ "$(/usr/local/bin/pnpm --version)" = "$PNPM_V" ] || die "the wrong version of Node or pnpm is in use"
step "installed Node $NODE_V and pnpm $PNPM_V. Every download matched its pinned hash"

# 3. The code, from GitHub.
git clone -q https://github.com/talk2francis/Marque.git "$APP"
git -C "$APP" cat-file -e "$COMMIT^{commit}" 2>/dev/null || die "that commit is not in the repository"
[ "$CI" = 1 ] || git -C "$APP" merge-base --is-ancestor "$COMMIT" origin/main || die "that commit is not on main"
git -C "$APP" -c core.hooksPath=/dev/null checkout -q --detach "$COMMIT"
cmp -s "$(readlink -f "$0")" "$APP/ops/restore/restore-new-host.sh" || die "this script is not the copy in commit $COMMIT. Use the script and commit that belong together"
step "cloned the public code at $COMMIT"

# 4. Settings, database logins and empty databases. settings.mjs prints only "KEY role database".
install -d -m 700 /root/.marque
( umask 077; /usr/local/bin/node "$APP/ops/restore/settings.mjs" "$MODE" "${SETTINGS:-$HOST}" > "$WORK/databases" )
q() { /usr/local/bin/node "$APP/ops/restore/restore-trial.mjs" "$@"; }
step "made the settings file, the database logins and two empty databases"

# 5. The data.
restore() {
  if [ "$MODE" = rebuild ]; then
    q "$1" "$(realpath "$2")"
  else
    gunzip -c "$2" | q "$1" --legacy-sql
  fi
  q "$1" --analyze
  q "$1" --verify-login
}
count() {
  q "$1" --count "$2"
}
restore CHARTERS_DATABASE_URL "$CHARTERS"
step "restored the Charters database"
restore DATABASE_URL "$MAIN"
step "restored the main database"
for t in agent probe conformance_result receipt sealed_call commerce_job commerce_event hire_intent rating; do
  n="$(count DATABASE_URL "$t")"
  echo "    $t: $n rows"
done
n="$(count CHARTERS_DATABASE_URL charter_v2)"
echo "    charter_v2: $n rows"

# 6. The website.
cd "$APP"
pnpm install --frozen-lockfile --reporter=silent </dev/null
step "installed the locked packages"
bash scripts/build-web.sh > "$WORK/build.log" 2>&1 </dev/null || { tail -25 "$WORK/build.log"; die "the website did not build. The full log is $WORK/build.log"; }
step "built the website"

install -m 644 "$APP"/ops/restore/marque-restore-web.service "$APP"/ops/restore/marque-restore-edge.service /etc/systemd/system/
if [ "$MODE" = drill ]; then
  # The site's password is made here. Only its one-way hash goes in Caddy's settings.
  ( umask 077
    openssl rand -hex 16 > "$WORK/site-password.txt"
    H="$(caddy hash-password < "$WORK/site-password.txt")"
    TLS=''; [ "$CI" = 0 ] || TLS='tls internal'
    printf 'HOME=/root\nDRILL_HOST=%s\nDRILL_HASH=%s\nDRILL_TLS=%s\n' "$HOST" "$H" "$TLS" > "$WORK/caddy.env" )
  install -m 644 "$APP/ops/restore/marque-restore-caddy.service" /etc/systemd/system/
fi
systemctl daemon-reload
systemctl start marque-restore-web marque-restore-edge </dev/null
up=0; for _ in $(seq 1 90); do if curl -fsS -o /dev/null -m 10 http://127.0.0.1:3200/api/health 2>/dev/null; then up=1; break; fi; sleep 2; done
[ "$up" = 1 ] || die "the website did not answer. See: journalctl -u marque-restore-web"
up=0; for _ in $(seq 1 30); do if curl -fsS -o /dev/null -m 60 http://127.0.0.1:3200/ 2>/dev/null; then up=1; break; fi; sleep 2; done
[ "$up" = 1 ] || die "the home page did not load. See: journalctl -u marque-restore-web"
step "the website answers on this server: /api/health and the home page"
if [ "$MODE" = drill ]; then
  systemctl start marque-restore-caddy </dev/null
  sleep 3
  systemctl is-active -q marque-restore-caddy || die "Caddy did not start. See: journalctl -u marque-restore-caddy"
  step "Caddy is serving https://$HOST. It needs DNS to point here before it can get its certificate"
fi

# 7. What is running. Anything else of Marque's is a failure.
RUN="$(systemctl list-units --no-legend --plain --type=service --state=running 'marque*' | awk '{print $1}' | sort | paste -sd' ')"
WANT='marque-restore-edge.service marque-restore-web.service'
[ "$MODE" = rebuild ] || WANT="marque-restore-caddy.service $WANT"
echo "    Marque services running: $RUN"
[ "$RUN" = "$WANT" ] || die "the running services are not exactly: $WANT"
! pgrep -f "$APP/(apps/worker|agents)/" >/dev/null || die "a Marque worker or seller is running"
echo "TOTAL $(( $(date +%s) - T0 )) seconds"
trap - ERR
if [ "$MODE" = drill ]; then
  echo "PASS: the read-only drill copy is running. No worker, alert or signing service was started."
  echo "The site's user name is marque. To see its password, run: cat $WORK/site-password.txt"
else
  echo "PASS: the restored site answers only on this server. No worker, alert or signing service was started, and nothing is public."
fi
