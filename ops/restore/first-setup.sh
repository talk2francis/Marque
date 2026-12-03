#!/usr/bin/env bash
# First setup of a new web server, before anything is restored. Run as root, from your own device, on a new Ubuntu 24.04
# server. Keep this login open, and test a second login before you close it:
#   bash first-setup.sh first-setup.conf
# It deletes nothing, installs no Marque code, and needs no secret. Everything it can check, it checks before it changes
# anything. It can be run again.
# first-setup.conf is private. It is read as data and never run. See first-setup.conf.example.
set -euo pipefail
umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
die() { echo "FAIL: $*"; exit 1; }
trap 'echo "FAIL: stopped at line $LINENO. Keep this login open, and do not restart the server"' ERR
[ "$(id -u)" = 0 ] || die "run this as root"
show_logins() {
  local boots log accepted
  boots="$(journalctl --list-boots --utc --no-pager)" || die "could not read the journal's boot history"
  [ -n "$boots" ] || die "the journal has no boot history"
  log="$(journalctl --utc --no-pager -q -o short-iso-precise -t sshd -t sshd-session)" ||
    die "could not read the SSH login history"
  accepted="$(awk '/: Accepted / { print }' <<<"$log")"
  [ -n "$accepted" ] || die "the journal has no accepted SSH logins"
  printf '%s\n' '- Retained boot history (UTC):' "$boots" '- Accepted SSH logins across all retained boots (UTC):' "$accepted"
}
if [ "${1:-}" = --show-logins ] && [ "$#" = 1 ]; then show_logins; exit 0; fi
[ $# = 1 ] && [ -f "$1" ] || die "usage: first-setup.sh --show-logins | first-setup.sh first-setup.conf"
CONF="$1"
conf() { awk -v k="$1" '$1==k { print $2 }' "$CONF"; }
AK=/root/.ssh/authorized_keys
HARD=/etc/ssh/sshd_config.d/00-marque-hardening.conf
SWAP=/swapfile-marque
IP4='^([0-9]{1,3}\.){3}[0-9]{1,3}$'; IP6='^[0-9a-fA-F:]+:[0-9a-fA-F:]*(/[0-9]{1,3})?$'

# 1. Checks. Nothing is changed until they all pass.
. /etc/os-release
[ "$ID $VERSION_ID" = "ubuntu 24.04" ] || die "this needs Ubuntu 24.04"
[ "$(uname -m)" = x86_64 ] || die "this needs an x86-64 (AMD or Intel) server, not ARM"
[ ! -e /root/marque ] && [ ! -e /root/.marque ] || die "this server already has Marque files, so it is not new"
mapfile -t KEYS < <(conf founder_key); mapfile -t BLOCK < <(conf block_ssh_from)
[ "${#KEYS[@]}" = 3 ] || die "the settings file must list exactly three founder_key lines"
for k in "${KEYS[@]}"; do [[ "$k" =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] || die "a founder_key is not a SHA256 fingerprint"; done
[ "$(printf '%s\n' "${KEYS[@]}" | sort -u | wc -l)" = 3 ] || die "the same founder_key is listed twice"
[ "${#BLOCK[@]}" -gt 0 ] || die "the settings file needs at least one block_ssh_from line"
for a in "${BLOCK[@]}"; do [[ "$a" =~ $IP4 || "$a" =~ $IP6 ]] || die "a block_ssh_from address is not valid"; done
[ -f "$AK" ] && [ ! -L "$AK" ] || die "$AK is missing or is a link"
if grep -vE '^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) |^[[:space:]]*(#|$)' "$AK" >/dev/null; then die "a line in $AK has extra options or is not a key"; fi
HAVE="$(ssh-keygen -lf "$AK" | awk '{print $2}' | sort)"
[ "$HAVE" = "$(printf '%s\n' "${KEYS[@]}" | sort)" ] || die "root's SSH keys are not exactly the three listed ones. Nothing was changed"
OTHER="$(find / -xdev \( -name authorized_keys -o -name authorized_keys2 \) -type f -size +0 ! -path "$AK" 2>/dev/null | paste -sd' ')"
[ -z "$OTHER" ] || die "another file also accepts SSH keys: $OTHER"
# The address of this login must not be one that is about to be blocked. python3 also understands address ranges.
FROM="${SSH_CONNECTION:-}"; FROM="${FROM%% *}"
[ -n "$FROM" ] || die "run this inside an SSH login (if you used sudo, use: sudo --preserve-env=SSH_CONNECTION bash first-setup.sh first-setup.conf)"
python3 -I - "$FROM" "${BLOCK[@]}" <<'PY' || die "you are logged in from an address that is about to be blocked, or an address is not valid. Log in from your own device"
import ipaddress, sys
me = ipaddress.ip_address(sys.argv[1].split('%')[0])
me = getattr(me, 'ipv4_mapped', None) or me
nets = [ipaddress.ip_network(a, strict=False) for a in sys.argv[2:]]
# Never block everything, or a very wide range, by mistake.
wide = any(n.prefixlen < (32 if n.version == 4 else 48) for n in nets)
sys.exit(1 if wide or any(me.version == n.version and me in n for n in nets) else 0)
PY
WANT="$(printf '%s\n' '# Marque web server: SSH accepts keys only. This file is read before the image'"'"'s own SSH settings.' \
  'PubkeyAuthentication yes' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin prohibit-password' \
  'PermitEmptyPasswords no' 'AuthenticationMethods publickey')"
if [ -e "$HARD" ] || [ -L "$HARD" ]; then [ ! -L "$HARD" ] && [ "$(cat "$HARD")" = "$WANT" ] || die "$HARD is already here, but is different"; fi
[ "$(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | paste -sd' ')" = 22 ] || die "SSH does not use only port 22"
grep -qE '^Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config || die "the SSH settings do not read /etc/ssh/sshd_config.d"
if [ -e "$SWAP" ] || [ -L "$SWAP" ]; then grep -q "^$SWAP " /proc/swaps || die "$SWAP is already here, but is not in use"; fi
if [ ! -e "$SWAP" ] && [ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -lt 60 ]; then die "this needs at least 60 GB of free disk"; fi
show_logins
echo "- checks passed. Root accepts exactly these three SSH keys:"
while read -r _ fp rest; do
  label="$(sed -E 's/ ?\([A-Z0-9-]+\)$//' <<<"$rest" | tr -cd '[:alnum:] ._@:+-')"
  case "$label" in ''|'no comment') label='(no label)' ;; esac
  echo "    ending ${fp: -4}: $label"
done < <(ssh-keygen -lf "$AK")

# 2. The firewall. The block rules come first, because ufw uses the first rule that matches.
apt-get update -qq </dev/null >/dev/null
apt-get install -y -qq --no-install-recommends ufw unattended-upgrades </dev/null >/dev/null
ufw limit 22/tcp >/dev/null
for a in "${BLOCK[@]}"; do
  case "$a" in *:*) ufw prepend deny from "$a" to any port 22 proto tcp >/dev/null ;; *) ufw insert 1 deny from "$a" to any port 22 proto tcp >/dev/null ;; esac
done
ufw default deny incoming >/dev/null
ufw --force enable >/dev/null
echo "- the firewall is on. It lets in only SSH, and blocks SSH from the old server"

# 3. SSH: keys only. The settings are tested before they are used. "reload" keeps this login open.
if [ ! -e "$HARD" ]; then printf '%s\n' "$WANT" > "$HARD.new"; chmod 644 "$HARD.new"; mv -n -- "$HARD.new" "$HARD"; fi
sshd -t || die "the SSH settings are not valid, so they were not used. Keep this login open"
systemctl reload ssh </dev/null || die "SSH did not load its new settings. Keep this login open"
echo "- SSH accepts keys only"

# 4. Security updates, and swap so that a build does not run out of memory.
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
if [ ! -e "$SWAP" ]; then
  ( umask 077; fallocate -l 8G "$SWAP" ); chmod 600 "$SWAP"; mkswap "$SWAP" >/dev/null; swapon "$SWAP"
fi
grep -qF "$SWAP none swap sw 0 0" /etc/fstab || printf '%s none swap sw 0 0\n' "$SWAP" >> /etc/fstab
echo "- automatic security updates are on, with 8 GB of extra swap"

# 5. Check the result, not just that each command ran.
C="$(sshd -T)"
for w in 'passwordauthentication no' 'kbdinteractiveauthentication no' 'permitemptypasswords no' 'authenticationmethods publickey' 'pubkeyauthentication yes'; do
  grep -qxF -- "$w" <<<"$C" || die "the SSH setting '$w' is not in use"
done
grep -qE '^permitrootlogin (prohibit-password|without-password)$' <<<"$C" || die "root can still use a password for SSH"
S="$(ufw status verbose)"
grep -q '^Status: active' <<<"$S" && grep -q '^Default: deny (incoming)' <<<"$S" || die "the firewall is not on as expected"
N="$(ufw status numbered)"
for a in "${BLOCK[@]}"; do
  b="$(grep -nF -- "$a" <<<"$N" | grep 'DENY IN' | head -1 | cut -d: -f1 || true)"
  case "$a" in *:*) l="$(grep -n 'LIMIT IN' <<<"$N" | grep '(v6)' | head -1 | cut -d: -f1 || true)" ;; *) l="$(grep -n 'LIMIT IN' <<<"$N" | grep -v '(v6)' | head -1 | cut -d: -f1 || true)" ;; esac
  [ -n "$b" ] && [ -n "$l" ] && [ "$b" -lt "$l" ] || die "a block rule is missing, or comes after the rule that allows SSH"
done
grep -q "^$SWAP " /proc/swaps || die "the swap file is not in use"
[ "$(ssh-keygen -lf "$AK" | awk '{print $2}' | sort)" = "$HAVE" ] || die "root's SSH keys changed during setup"
trap - ERR
echo "PASS: first setup is finished. Keep this login open. Now log in again from a second window before you close it."
