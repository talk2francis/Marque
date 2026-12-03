#!/usr/bin/env bash
# Sets up the signing host. Run as root, only after check.sh has passed:   bash setup.sh
# It makes no signing keys and starts no sellers. It starts only the private link to the web server. It can be run again safely.
set -Eeuo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd /
. "$HERE/lib.sh"
trap 'echo "FAIL: setup stopped at line $LINENO. No seller was started and no signing key was made."' ERR
NODE_V=v22.23.2; NODE_SHA=d60acfe00a2932254bb0ad20e01b0d74397a0875595de719654b214f4b03f307
PNPM_V=9.15.9;   PNPM_SHA=cf86a7ad764406395d4286a6d09d730711720acc6d93e9dce9ac7ac4dc4a28a7
step() { echo "- $*"; }

# 1. The check must have passed in the last hour. MARQUE_SIGNER_TEST=1 skips that for a rehearsal with throwaway keys.
# It also marks the host, and the real setup stops while the mark or anything else from a rehearsal is still there.
TESTMARK=/root/.marque-signer-rehearsal
# FIRST=1 is the first real run. It uses no key or program that was already here, because someone else could have made
# it. If it does not finish, it removes the two keys it made, so the next try also makes new ones.
FIRST=0; NEW=(); WGKEY=/etc/wireguard/wg-marque.key; AGEKEY="$VAR/retiring/age.key"
undo() { [ "$FIRST" = 1 ] && [ ! -e "$ETC/setup-complete" ] && [ "${#NEW[@]}" -gt 0 ] && rm -f -- "${NEW[@]}"; return 0; }
trap undo EXIT
if [ "${MARQUE_SIGNER_TEST:-}" = 1 ]; then
  touch "$TESTMARK"; echo "REHEARSAL: use throwaway keys only"
else
  [ ! -e "$TESTMARK" ] || die "a rehearsal was run here and has not been cleaned up"
  [ -z "$(find "$VAR/keys" ! -type d -print -quit 2>/dev/null)" ] || [ -e "$ETC/setup-complete" ] || die "there are key files from an earlier run"
  if [ ! -e "$ETC/setup-complete" ]; then
    for f in "$WGKEY" "$AGEKEY"; do [ ! -e "$f" ] && [ ! -L "$f" ] || die "$f is already here, but this is the first setup. Stop, and do not delete it"; done
    FIRST=1
  fi
  R="$(find /root -maxdepth 1 -name 'signer-check-*.txt' -mmin -60 | sort | tail -1)"
  [ -n "$R" ] && [ "$(tail -1 "$R")" = "ALL CHECKS PASSED" ] || die "run check.sh first: its newest report must say ALL CHECKS PASSED and be less than an hour old"
fi
for f in approved-commit backup-recipient network.conf keeper.env old-keys.expected; do [ -s "$HERE/$f" ] || die "$f is missing from this folder"; done
grep -qE '^[0-9a-f]{40}$' "$HERE/approved-commit" || die "approved-commit is not a full commit ID"
grep -qE '^age1[02-9ac-hj-np-z]{58}$' "$HERE/backup-recipient" || die "backup-recipient is not an age public key"

N="$HERE/network.conf"
net() { awk -v k="$1" '$1==k{print $2}' "$N"; }
IP4='^([0-9]{1,3}\.){3}[0-9]{1,3}$'; IP6='^[0-9a-fA-F:]+(/[0-9]{1,3})?$'
PEER_HOST="$(net peer_host)"; PEER_PORT="$(net peer_port)"; PEER_KEY="$(net peer_key)"; mapfile -t BLOCK < <(net block_ssh_from)
[[ "$PEER_HOST" =~ $IP4 ]] && [[ "$PEER_PORT" =~ ^[0-9]{4,5}$ ]] && [[ "$PEER_KEY" =~ ^[A-Za-z0-9+/]{43}=$ ]] || die "network.conf needs a valid peer_host, peer_port and peer_key"
[ "${#BLOCK[@]}" -gt 0 ] || die "network.conf needs at least one block_ssh_from address"
for a in "${BLOCK[@]}"; do [[ "$a" =~ $IP4 || "$a" =~ $IP6 ]] || die "a block_ssh_from address is not valid"; done
grep -q '^Status: active' <<<"$(ufw status)" || die "the firewall is off"

step "Turning off the provider's boot tool, which can turn SSH password logins back on"
[ -s /etc/netplan/50-cloud-init.yaml ] || die "the saved network settings are missing"
touch /etc/cloud/cloud-init.disabled
step "Removing the image user's sudo rule"
rm -f /etc/sudoers.d/90-cloud-init-users; visudo -cq

step "Installing system packages"
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
apt-get update -qq </dev/null >/dev/null
apt-get install -y -qq --no-install-recommends age git ca-certificates curl xz-utils wireguard-tools iproute2 sudo </dev/null >/dev/null

step "Installing Node and pnpm (each download must match its saved SHA-256)"
[ "$FIRST" = 0 ] || rm -rf -- /opt/marque-signer /var/lib/marque-signer/build
mkdir -p "$OPT/releases" "$OPT/admin" "$ETC"; chmod 755 "$OPT" "$OPT/releases" "$OPT/admin" "$ETC"
T="$(mktemp -d)"
if [ ! -x "$NODE" ] || [ "$("$NODE" --version)" != "$NODE_V" ]; then
  curl -fsS --proto '=https' -o "$T/node.tar.xz" "https://nodejs.org/dist/$NODE_V/node-$NODE_V-linux-x64.tar.xz"
  echo "$NODE_SHA  $T/node.tar.xz" | sha256sum -c --quiet
  mkdir -p "$OPT/node"; tar -xJf "$T/node.tar.xz" -C "$OPT/node" --strip-components=1 --no-same-owner
fi
if [ "$(cat "$OPT/pnpm/.version" 2>/dev/null)" != "$PNPM_V" ]; then
  curl -fsS --proto '=https' -o "$T/pnpm.tgz" "https://registry.npmjs.org/pnpm/-/pnpm-$PNPM_V.tgz"
  echo "$PNPM_SHA  $T/pnpm.tgz" | sha256sum -c --quiet
  mkdir -p "$OPT/pnpm"; tar -xzf "$T/pnpm.tgz" -C "$OPT/pnpm" --strip-components=1 --no-same-owner; echo "$PNPM_V" > "$OPT/pnpm/.version"
fi
chown -R root:root "$OPT/node" "$OPT/pnpm"; chmod -R go-w "$OPT/node" "$OPT/pnpm"
rm -f -- "$T/node.tar.xz" "$T/pnpm.tgz"; rmdir "$T"

step "Installing the settings and commands"
install -m 644 -o root -g root "$HERE/services.conf" "$HERE/approved-commit" "$HERE/backup-recipient" "$ETC/"
install -m 644 -o root -g root "$HERE/lib.sh" "$OPT/admin/lib.sh"
install -m 755 -o root -g root "$HERE"/bin/marque-signer-* /usr/local/sbin/
install -m 755 -o root -g root "$HERE/login-alert.sh" "$HERE/run-seller.sh" "$HERE/run-worker.sh" "$HERE/notify.sh" "$HERE/health.sh" "$OPT/admin/"
grep -qE '^DATABASE_URL=postgres://signer_keeper:[A-Za-z0-9_-]{40,}@10\.77\.0\.1:5433/[a-z_]+$' "$HERE/keeper.env" && [ "$(grep -c . "$HERE/keeper.env")" = 1 ] || die "keeper.env must hold only the keeper's database address"
grep -vE '^\s*(#|$)' "$HERE/old-keys.expected" | grep -qvE '^([a-z][a-z0-9-]{1,40} 0x[0-9a-fA-F]{40}|charters-session-master secret)$' && die "old-keys.expected has a line that is not valid"
install -m 644 -o root -g root "$HERE/old-keys.expected" "$ETC/old-keys.expected"
install -m 600 -o root -g root "$HERE/keeper.env" "$ETC/keeper.env"
[ -e "$ETC/common.env" ] || install -m 600 -o root -g root /dev/null "$ETC/common.env"
chown root:root "$ETC/common.env"; chmod 600 "$ETC/common.env"

step "Creating one user for each service, one for builds, and the operator"
mkdir -p "$VAR/keys" "$VAR/work" "$VAR/home"; chown root:root "$VAR" "$VAR/keys" "$VAR/work" "$VAR/home"; chmod 711 "$VAR" "$VAR/keys" "$VAR/work" "$VAR/home"
add_user() { id "$1" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir "$VAR/home/$1" --shell /usr/sbin/nologin "$1"; install -d -m 700 -o "$1" -g "$1" "$VAR/home/$1"; }
while read -r u; do add_user "$u"; done < <(services 2 | sort -u)
# The store for old keys. No service runs as this user. Its age key opens the old keys and is used for nothing else.
add_user signer-retiring; install -d -m 700 -o signer-retiring -g signer-retiring "$VAR/retiring"
if [ ! -e "$AGEKEY" ]; then NEW+=("$AGEKEY"); as_user signer-retiring sh -c 'umask 377; age-keygen -o "$1" 2>/dev/null' _ "$AGEKEY"; fi
[ "$(stat -c '%U %a' "$VAR/retiring/age.key")" = "signer-retiring 400" ] || die "the old-key store's key has the wrong owner or mode"
add_user signer-builder; install -d -m 700 -o signer-builder -g signer-builder "$VAR/build"
# Ubuntu already has a system group named "operator", so this user gets a group of its own instead.
getent group signer-operator >/dev/null || groupadd signer-operator
id operator >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --gid signer-operator operator
[ "$(id -nG operator)" = signer-operator ] || die "the operator user is in other groups: $(id -nG operator)"
passwd -l operator >/dev/null; chmod 700 /home/operator
while read -r key user; do install -d -m 700 -o "$user" -g "$user" "$VAR/keys/$key"; done < <(services 6 2 | sort -u)
while read -r name user; do install -d -m 700 -o "$user" -g "$user" "$VAR/work/$name"; done < <(services 1 2)

step "Writing the operator's sudo rules"
S="$(mktemp)"
{ echo '# The operator may run these commands only. Each command checks its own arguments.'
  echo 'Defaults:operator !requiretty, env_reset, !setenv, use_pty, secure_path="/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin"'
  echo 'operator ALL=(root) NOPASSWD: /usr/local/sbin/marque-signer-keygen "", /usr/local/sbin/marque-signer-update ""'
  for a in start stop restart status; do for s in all sellers $(services 1); do echo "operator ALL=(root) NOPASSWD: /usr/local/sbin/marque-signer-ctl $a $s"; done; done
  for s in $(services 1); do echo "operator ALL=(root) NOPASSWD: /usr/local/sbin/marque-signer-logs $s"; done
} > "$S"
visudo -cqf "$S"; install -m 440 -o root -g root "$S" /etc/sudoers.d/marque-signer; rm -f -- "$S"; visudo -cq

# The same limits for every service: its own two folders are the only places it can write.
limits() { local name="$1" user="$2"; cat <<LIM
LimitCORE=0
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ReadWritePaths=$VAR/work/$name $VAR/home/$user
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectProc=invisible
ProcSubset=pid
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RemoveIPC=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @resources @debug @mount
LIM
}
worker_unit() { local name="$1" user="$2" key="$3" f="/etc/systemd/system/marque-signer-$1.service"
  cat > "$f" <<UNIT
[Unit]
Description=Marque worker $name
After=network-online.target wg-quick@wg-marque.service
Wants=network-online.target wg-quick@wg-marque.service
ConditionPathExists=$VAR/keys/$key/.env.local
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
User=$user
Group=$user
WorkingDirectory=$VAR/work/$name
Environment=HOME=$VAR/home/$user NODE_ENV=production PGPOOL_MAX=2
Environment=KEEPER_DIR=$VAR/keys/$key KEEPER_CHAINS=56
EnvironmentFile=$ETC/$name.env
ExecStart=$OPT/admin/run-worker.sh $name
Restart=always
RestartSec=15
TimeoutStopSec=330
MemoryMax=700M
TasksMax=64
$(limits "$name" "$user")

[Install]
WantedBy=multi-user.target
UNIT
  chmod 644 "$f"
}
step "Writing the services (none is enabled or started)"
while read -r name user kind port chain key; do
  if [ "$kind" = worker ]; then worker_unit "$name" "$user" "$key"; continue; fi
  if [ "$chain" = 97 ]; then path="/agents/$key/testnet"; else path="/agents/$key"; fi
  LIMITS="$(limits "$name" "$user")"
  cat > "/etc/systemd/system/marque-signer-$name.service" <<UNIT
[Unit]
Description=Marque seller $name
After=network-online.target wg-quick@wg-marque.service
Wants=network-online.target wg-quick@wg-marque.service
ConditionPathExists=$VAR/keys/$key/.env.local
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
User=$user
Group=$user
WorkingDirectory=$VAR/work/$name
Environment=HOME=$VAR/home/$user NODE_ENV=production AGENT_PORT=$port AGENT_BIND_HOST=10.77.0.2
Environment=MARQUE_AGENT_PUBLIC_URL=https://marque.trade$path ERC8183_AGENT_URL=https://marque.trade$path/erc8183
EnvironmentFile=$ETC/common.env
EnvironmentFile=$VAR/keys/$key/.env.local
ExecStartPre=$NODE $OPT/current/ops/signer/seller-config.mjs $name
ExecStart=$OPT/admin/run-seller.sh $key
Restart=always
RestartSec=5
MemoryMax=700M
TasksMax=128
$LIMITS

[Install]
WantedBy=multi-user.target
UNIT
  # See claim.mjs. It checks once a minute, and stops checking once it has finished.
  cat > "/etc/systemd/system/marque-signer-claim-$name.service" <<UNIT
[Unit]
Description=Marque identity claim for $name
After=network-online.target
Wants=network-online.target
ConditionPathExists=$VAR/keys/$key/.env.local
ConditionPathExists=!$VAR/work/$name/claim.done

[Service]
Type=oneshot
User=$user
Group=$user
WorkingDirectory=$VAR/work/$name
Environment=HOME=$VAR/home/$user NODE_ENV=production
EnvironmentFile=$ETC/common.env
ExecStart=$NODE $OPT/current/ops/signer/claim.mjs $key $chain $VAR/keys/$key $VAR/work/$name
TimeoutStartSec=240
MemoryMax=700M
TasksMax=64
$LIMITS
UNIT
  cat > "/etc/systemd/system/marque-signer-claim-$name.timer" <<UNIT
[Unit]
Description=Marque identity claim for $name, once a minute

[Timer]
OnActiveSec=30
OnUnitInactiveSec=60
AccuracySec=10
RandomizedDelaySec=15

[Install]
WantedBy=timers.target
UNIT
  chmod 644 "/etc/systemd/system/marque-signer-$name.service" "/etc/systemd/system/marque-signer-claim-$name".{service,timer}
done < <(services 1 2 3 4 5 6)
systemctl daemon-reload

step "Adding the health check"
cat > /etc/systemd/system/marque-signer-health.service <<UNIT
[Unit]
Description=Signing server health check

[Service]
Type=oneshot
ExecStart=$OPT/admin/health.sh
TimeoutStartSec=240
UNIT
cat > /etc/systemd/system/marque-signer-health.timer <<UNIT
[Unit]
Description=Signing server health check, every 5 minutes

[Timer]
OnBootSec=5min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT
chmod 644 /etc/systemd/system/marque-signer-health.service /etc/systemd/system/marque-signer-health.timer
systemctl daemon-reload; systemctl enable -q --now marque-signer-health.timer </dev/null

step "Turning off crash dumps, and adding login alerts"
# A crash dump could hold a key. Ubuntu's crash reporter sets its own dump handler at every boot, after the setting
# below, so it has to be masked too. Stopping it resets the handler, so this comes first.
for u in apport.service apport-autoreport.path apport-autoreport.timer apport-forward.socket; do
  systemctl cat "$u" >/dev/null 2>&1 && systemctl mask -q --now "$u" </dev/null
done
mkdir -p /etc/systemd/coredump.conf.d; printf '[Coredump]\nStorage=none\nProcessSizeMax=0\n' > /etc/systemd/coredump.conf.d/marque-signer.conf
printf 'kernel.core_pattern=|/bin/false\nfs.suid_dumpable=0\nkernel.yama.ptrace_scope=2\n' > /etc/sysctl.d/60-marque-signer.conf; sysctl -q -p /etc/sysctl.d/60-marque-signer.conf
dumps_off || die "crash dumps are still on"
L='session optional pam_exec.so quiet /opt/marque-signer/admin/login-alert.sh'
grep -qxF "$L" /etc/pam.d/sshd || echo "$L" >> /etc/pam.d/sshd
sshd -t

step "Setting up the private link to the web server"
# This host connects out, so it needs no new public port. Through the link the web server can reach the seller ports only.
W=/etc/wireguard; install -d -m 700 -o root -g root "$W"
[ -s "$WGKEY" ] || { NEW+=("$WGKEY"); ( umask 077; wg genkey > "$WGKEY" ); }
chmod 600 "$W/wg-marque.key"
( umask 077; cat > "$W/wg-marque.conf" <<WG
[Interface]
Address = 10.77.0.2/30
PostUp = wg set %i private-key $W/wg-marque.key

[Peer]
PublicKey = $PEER_KEY
Endpoint = $PEER_HOST:$PEER_PORT
AllowedIPs = 10.77.0.1/32
PersistentKeepalive = 25
WG
)
# Block rules go first, because ufw uses the first rule that matches.
ufw insert 1 deny in on wg-marque to any port 22 proto tcp >/dev/null
for ports in 8610:8615 8620:8625; do ufw allow in on wg-marque from 10.77.0.1 to 10.77.0.2 port "$ports" proto tcp >/dev/null; done
if [ "${MARQUE_SIGNER_TEST:-}" = 1 ]; then
  echo "  REHEARSAL: SSH from the blocked addresses is still allowed"
else
  for a in "${BLOCK[@]}"; do
    case "$a" in *:*) ufw prepend deny from "$a" to any port 22 proto tcp >/dev/null ;; *) ufw insert 1 deny from "$a" to any port 22 proto tcp >/dev/null ;; esac
  done
fi
systemctl enable -q wg-quick@wg-marque </dev/null; systemctl restart wg-quick@wg-marque </dev/null
[ "$(ip -4 -o addr show dev wg-marque | awk '{print $4}')" = 10.77.0.2/30 ] || die "the private link's address is missing"

step "Installing the approved code"
/usr/local/sbin/marque-signer-update

step "Testing that the operator is locked out"
P="$(mktemp -d /var/lib/marque-signer/keys/.probe.XXXXXX)"; echo test > "$P/file"; chown -R signer-keel:signer-keel "$P"; chmod 700 "$P"; chmod 400 "$P/file"
O() { setpriv --reuid=operator --regid=signer-operator --init-groups env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/home/operator "$@" </dev/null >/dev/null 2>&1; }
fails=0; must_fail() { if O "$@"; then echo "  FAIL  the operator could run: $*"; fails=1; fi; }
[ "$(as_user signer-keel cat "$P/file")" = test ] || { echo "  FAIL  the probe file is not readable by its own user"; fails=1; }
must_fail cat "$P/file"; must_fail ls "$VAR/keys"; must_fail cat "$VAR/retiring/age.key"
while read -r u; do as_user "$u" cat "$VAR/retiring/age.key" >/dev/null 2>&1 && { echo "  FAIL  $u could read the old-key store"; fails=1; }; done < <({ services 2; echo signer-builder; } | sort -u)
[ "$(as_user signer-retiring head -c 1 "$VAR/retiring/age.key")" = "#" ] || { echo "  FAIL  signer-retiring cannot read its own key"; fails=1; }
while read -r k; do must_fail ls "$VAR/keys/$k"; done < <(services 6 | sort -u)
must_fail cat "$ETC/common.env"; must_fail touch "$ETC/approved-commit"; must_fail touch "$OPT/current/ops/signer/keygen.mjs"; must_fail touch /usr/local/sbin/marque-signer-ctl
C=/usr/local/sbin/marque-signer
# These must be refused by sudo itself, so check its message: a command that only failed to run would not prove anything.
refused() { local out; out="$(setpriv --reuid=operator --regid=signer-operator --init-groups env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/home/operator sudo -n "$@" 2>&1 </dev/null)" && { echo "  FAIL  sudo allowed: $*"; fails=1; return; }; case "$out" in *'a password is required'*|*'not allowed'*) ;; *) echo "  FAIL  sudo did not refuse this, it failed another way: $*"; fails=1 ;; esac; }
refused /usr/bin/true; refused /bin/bash -c true; refused -u signer-keel /usr/bin/true; refused /usr/bin/systemctl status; refused /usr/bin/journalctl
refused $C-ctl status; refused $C-ctl start sshd; refused $C-ctl status keel extra; refused $C-ctl status 'keel bound'; refused $C-logs ../ssh; refused $C-logs all
refused $C-keygen x; refused $C-update x; refused VAR=/tmp $C-ctl status all
# Control: an allowed command must really run. Without this, a broken sudo setup would look like a perfect lockout.
out="$(setpriv --reuid=operator --regid=signer-operator --init-groups env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/home/operator sudo -n marque-signer-ctl status all 2>&1 </dev/null || true)"
[ "$(grep -cE '^  [a-z-]+: (running|not answering)' <<<"$out")" = "$(services 1 | grep -c .)" ] || { echo "  FAIL  the operator's allowed command did not run"; fails=1; }
# One service's user must not be able to read another service's key folder.
as_user signer-bound cat "$P/file" >/dev/null 2>&1 && { echo "  FAIL  one service user could read another's file"; fails=1; }
rm -f -- "$P/file"; rmdir "$P"
[ "$fails" = 0 ] || die "the operator lockout test failed. Do not create keys."
[ "${MARQUE_SIGNER_TEST:-}" = 1 ] || touch "$ETC/setup-complete"
trap - ERR
echo "This server's public link key (safe to share): $(wg pubkey < /etc/wireguard/wg-marque.key)"
echo "Public key for encrypting the old keys (safe to share): $(as_user signer-retiring age-keygen -y "$VAR/retiring/age.key")"
echo "PASS: setup is finished. No signing key was made and no seller was started."
