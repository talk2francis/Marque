#!/usr/bin/env bash
# CI test for first-setup.sh. Only for a throwaway Ubuntu 24.04 machine: it replaces root's SSH keys with test keys.
# Run as root:   bash test-first-setup.sh WORK_DIR
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "This only runs in GitHub Actions, because it replaces root's SSH keys"; exit 1; }
W="$1"; S="$(dirname "$(readlink -f "$0")")/first-setup.sh"; bad=0
AK=/root/.ssh/authorized_keys; HARD=/etc/ssh/sshd_config.d/00-marque-hardening.conf
say() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: '$2', not '$3'"; bad=1; fi; }
mkdir -p "$W"; install -d -m 700 /root/.ssh
for n in one two three four; do ssh-keygen -q -t ed25519 -N '' -C "test key $n" -f "$W/$n"; done
fp() { ssh-keygen -lf "$W/$1.pub" | awk '{print $2}'; }
cat "$W/one.pub" "$W/two.pub" "$W/three.pub" > "$AK"; chmod 600 "$AK"
good() { printf 'founder_key %s\nfounder_key %s\nfounder_key %s\nblock_ssh_from 203.0.113.10\nblock_ssh_from 2001:db8::/64\n' "$(fp one)" "$(fp two)" "$(fp three)"; }
good > "$W/good.conf"
export SSH_CONNECTION="198.51.100.7 50000 192.0.2.1 22"
# CI machines have less free disk than a real server, so only the free-space check gets a made-up answer.
df() { printf 'Avail\n80G\n'; }
export -f df
changed() { if [ -e "$HARD" ] || ufw status 2>/dev/null | grep -q '^Status: active' || [ -e /swapfile-marque ]; then echo yes; else echo no; fi; }
refuse() { # refuse "expected words" CONF [SSH_CONNECTION]
  local out
  if out="$(SSH_CONNECTION="${3-$SSH_CONNECTION}" bash "$S" "$2" 2>&1)"; then echo "NOT REFUSED: $1"; bad=1
  elif ! grep -qF -- "$1" <<<"$out"; then echo "REFUSED FOR ANOTHER REASON: $1 -> $(tail -2 <<<"$out")"; bad=1
  else echo "refused: $1"; fi
  say "  nothing changed" "$(changed)" no
}
say "before: nothing is set up yet" "$(changed)" no
# Some GitHub runner images include a key file for packer or ubuntu. Verify that setup refuses it, then preserve it
# under a fixture-only filename so the remaining cases run with just the three test keys.
for P in /home/packer/.ssh/authorized_keys /home/ubuntu/.ssh/authorized_keys; do
  if [ -s "$P" ]; then
    refuse "another file also accepts SSH keys:" "$W/good.conf"
    mv -n -- "$P" "$P.from-the-image"
    [ ! -e "$P" ] || { echo "FAIL could not prepare the disposable runner image"; exit 1; }
  fi
done

head -2 "$W/good.conf" > "$W/two-keys.conf"; echo "block_ssh_from 203.0.113.10" >> "$W/two-keys.conf"
refuse "exactly three founder_key lines" "$W/two-keys.conf"
grep founder_key "$W/good.conf" > "$W/no-block.conf"; refuse "at least one block_ssh_from" "$W/no-block.conf"
sed 's/203.0.113.10/not-an-address/' "$W/good.conf" > "$W/bad-address.conf"; refuse "a block_ssh_from address is not valid" "$W/bad-address.conf"
refuse "about to be blocked" "$W/good.conf" "203.0.113.10 50000 192.0.2.1 22"
refuse "about to be blocked" "$W/good.conf" "::ffff:203.0.113.10 50000 192.0.2.1 22"
refuse "about to be blocked" "$W/good.conf" "2001:db8::5 50000 2001:db8:1::1 22"
sed 's#2001:db8::/64#2001::/16#' "$W/good.conf" > "$W/wide.conf"; refuse "about to be blocked, or an address is not valid" "$W/wide.conf"
refuse "run this inside an SSH login" "$W/good.conf" ""
cat "$W/four.pub" >> "$AK"; refuse "not exactly the three listed ones" "$W/good.conf"
{ cat "$W/one.pub" "$W/two.pub"; printf 'command="/bin/true" '; cat "$W/three.pub"; } > "$AK"; refuse "has extra options" "$W/good.conf"
cat "$W/one.pub" "$W/two.pub" "$W/three.pub" > "$AK"
install -d -m 700 /opt/test-home/.ssh; cp "$W/four.pub" /opt/test-home/.ssh/authorized_keys; refuse "another file also accepts SSH keys" "$W/good.conf"
: > /opt/test-home/.ssh/authorized_keys

try() { ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile="$W/known" -o IdentitiesOnly=yes -o ConnectTimeout=10 "$@" root@127.0.0.1 'echo LOGIN-WORKED' 2>&1; }
say "a listed key can log in before setup" "$(try -i "$W/one" | grep -c '^LOGIN-WORKED$')" 1
journalctl --sync
login_report="$(bash "$S" --show-logins)"
say "the report includes the accepted login" "$(grep -c 'Accepted publickey for root from 127.0.0.1' <<<"$login_report")" 1
say "the report made no setup changes" "$(changed)" no

echo "== a good run"
if bash "$S" "$W/good.conf"; then echo "ok   it passed"; else echo "FAIL the good run failed"; bad=1; fi
T="$(sshd -T)"
say "SSH refuses passwords" "$(grep -cxE 'passwordauthentication no|kbdinteractiveauthentication no|authenticationmethods publickey' <<<"$T")" 3
say "the firewall blocks the old server before it allows SSH, on IPv4" "$(ufw status numbered | grep -E '203\.0\.113\.10|LIMIT IN' | grep -v '(v6)' | head -1 | grep -c 'DENY IN')" 1
say "and on IPv6" "$(ufw status numbered | grep -E '2001:db8::|\(v6\)' | head -1 | grep -c 'DENY IN')" 1
say "only SSH is let in" "$(ufw status | grep -E 'ALLOW|LIMIT' | awk '{print $1}' | sort -u | paste -sd' ')" "22/tcp"
say "the swap file is in use, private, and starts at boot" "$(grep -c '^/swapfile-marque ' /proc/swaps)/$(stat -c '%a' /swapfile-marque)/$(grep -c '^/swapfile-marque ' /etc/fstab)" "1/600/1"
say "root still accepts exactly the three keys" "$(ssh-keygen -lf "$AK" | awk '{print $2}' | sort | paste -sd' ')" "$(printf '%s\n' "$(fp one)" "$(fp two)" "$(fp three)" | sort | paste -sd' ')"

echo "== real logins on this machine, through SSH"
say "CONTROL: a listed key can log in" "$(try -i "$W/one" | grep -c '^LOGIN-WORKED$')" 1
say "a key that is not listed is refused" "$(try -i "$W/four" | grep -c 'Permission denied (publickey)')" 1
say "a password is not even offered" "$(ssh -o BatchMode=no -o NumberOfPasswordPrompts=1 -o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive -o StrictHostKeyChecking=no -o UserKnownHostsFile="$W/known" root@127.0.0.1 true </dev/null 2>&1 | grep -c 'Permission denied (publickey)')" 1

echo "== running it again"
before="$(ufw status numbered | sha256sum; sha256sum "$HARD" /etc/fstab)"
if bash "$S" "$W/good.conf" >/dev/null; then echo "ok   a second run passed"; else echo "FAIL the second run failed"; bad=1; fi
say "and changed nothing" "$(ufw status numbered | sha256sum; sha256sum "$HARD" /etc/fstab)" "$before"
[ "$bad" = 0 ] && echo "PASS: first setup" || { echo "FAIL"; exit 1; }
