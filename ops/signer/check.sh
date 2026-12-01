#!/usr/bin/env bash
# Read-only check of a fresh signing host, run as root before setup.sh. It changes nothing on the server except the
# one report file in /root, and it prints no addresses and no secrets.
#   bash check.sh expected.conf
# expected.conf is private (it is not in the repository). See expected.conf.example.
# What it cannot show: someone who had root could change logs, tools or the kernel to hide from any check that runs on
# the same machine. A pass means "nothing unexpected was found", not "nothing is there".
set -u
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C TZ=UTC
unset LD_PRELOAD LD_LIBRARY_PATH BASH_ENV ENV
umask 077
[ "$(id -u)" = 0 ] || { echo "FAIL: run this as root"; exit 1; }
CONF="${1:-}"; [ -f "$CONF" ] || { echo "FAIL: give the expected.conf file"; exit 1; }
REPORT="/root/signer-check-$(date -u +%Y%m%dT%H%M%SZ).txt"
FAILS=(); NOTES=0
say() { echo "$*" | tee -a "$REPORT"; }
ok() { say "  ok    $*"; }
bad() { say "  FAIL  $*"; FAILS+=("$*"); }
# "begin" marks where a group of checks starts. "group" says ok only if nothing in that group failed.
MARK=0; begin() { MARK=${#FAILS[@]}; }
group() { if [ "${#FAILS[@]}" = "$MARK" ]; then ok "$*"; fi; }
# conf KEY prints every value for KEY, one per line. The file is read as data and never executed.
conf() { awk -v k="$1" '$1==k { $1=""; sub(/^ +/, ""); print }' "$CONF"; }
has_line() { grep -qxF -- "$1" <<<"$2"; }
# /bin, /sbin and /lib are links into /usr, so both spellings of a path count as the same file.
norm() { sed -E 's#^/(bin|sbin|lib|lib32|lib64|libx32)/#/usr/\1/#'; }
# Every path that belongs to a package, read once (asking dpkg about each file takes many minutes).
OWNED="$(cat /var/lib/dpkg/info/*.list <(cat /var/lib/dpkg/info/*.conffiles 2>/dev/null | awk '{print $1}') <(dpkg-divert --list 2>/dev/null | awk '{print $3; print $5}') | norm | sort -u)"
# unowned reads paths and prints the ones that belong to no package.
unowned() { norm | sort -u | comm -23 - <(printf '%s\n' "$OWNED"); }
# allowed FILE: the file's hash is listed in expected.conf as "allow_file SHA256 PATH".
allowed() { has_line "$(sha256sum -- "$1" | cut -d' ' -f1) $1" "$(conf allow_file)"; }

SELF="$(dirname "$(readlink -f "$0")")"; CDIR="$(dirname "$(readlink -f "$CONF")")"; CHANGED="$(conf allow_changed)"
# skip FILE: this check's own files, or a pattern listed in expected.conf as "allow_changed".
skip() { case "$1" in "$SELF"/*|"$CDIR"/*|/root/signer-check-*.txt) return 0 ;; esac; local p; while read -r p; do [ -n "$p" ] || continue; case "$1" in $p) return 0 ;; esac; done <<<"$CHANGED"; return 1; }

BOOT="$(conf first_boot_utc)"; FOUNDER="$(conf founder_key)"; AGENT="$(conf agent_key)"
for k in host_key first_boot_utc founder_key agent_key agent_cutoff_utc; do [ -n "$(conf "$k")" ] || { echo "FAIL: $k is missing from $CONF"; exit 1; }; done
BOOT_S=$(date -u -d "$BOOT" +%s) || { echo "FAIL: first_boot_utc is not a time"; exit 1; }
CUT_S=$(date -u -d "$(conf agent_cutoff_utc)" +%s) && [ "$CUT_S" -le "$(date -u +%s)" ] || { echo "FAIL: agent_cutoff_utc is not a time in the past"; exit 1; }
# agent_final_login FROM TO: one more setup-key login is allowed in this window, the one that removes the key. Its
# exact time cannot be listed, because this file is finished and reviewed before the key is removed.
FROM_S=0; TO_S=0; FINAL="$(conf agent_final_login)"
if [ -n "$FINAL" ]; then
  [ "$(wc -l <<<"$FINAL")" = 1 ] && [ "$(wc -w <<<"$FINAL")" = 2 ] && FROM_S=$(date -u -d "${FINAL% *}" +%s) && TO_S=$(date -u -d "${FINAL#* }" +%s) && [ "$FROM_S" -lt "$TO_S" ] || { echo "FAIL: agent_final_login needs one line with a start time and a later end time"; exit 1; }
fi
[ "$(grep -c . <<<"$FOUNDER")" = 3 ] || { echo "FAIL: expected.conf must list exactly three founder keys"; exit 1; }
say "Signing host check, $(date -u +%FT%TZ). Times are UTC."

say "1. This is the right server"
if [ "$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')" = "$(conf host_key)" ]; then ok "host key matches"; else bad "host key does not match: wrong server?"; fi

say "2. Every login since the reinstall"
LOG="$(journalctl --no-pager -q -o short-unix -t sshd -t sshd-session 2>/dev/null)"
FIRST="$(journalctl --no-pager -q -o short-unix 2>/dev/null | head -1 | cut -d. -f1)"
if [ -n "$FIRST" ] && [ $((FIRST - BOOT_S)) -le 120 ] && [ $((BOOT_S - FIRST)) -le 120 ]; then ok "the log starts at the first boot"; else bad "the system log does not start at the first boot, so logins could be missing"; fi
# A log file can fail once just because it is being written. A damaged file fails every time, so it gets three tries.
VF=1; for _ in 1 2 3; do journalctl --sync 2>/dev/null; V="$(journalctl --verify 2>&1)"; if ! grep -qi 'FAIL' <<<"$V"; then VF=0; break; fi; sleep 3; done
if [ "$VF" = 1 ]; then bad "journalctl --verify reports damaged log files (three times in a row)"; else ok "log files are readable and not damaged"; fi
na=0; nf=0; final=0; KEYS="$(ssh-keygen -lf /root/.ssh/authorized_keys 2>/dev/null | awk '{print $2}' | sort)"
# Each listed time may explain only one login, even when two listed times are the same second.
declare -a T_agent=() T_password=() T_console=() T_rootsudo=(); declare -A TAKEN=()
load() { local -n arr="T_$1"; local t; while read -r t; do [ -n "$t" ] && arr+=("$(date -u -d "$t" +%s)"); done < <(sort); }
load agent < <(conf agent_login); load password < <(conf confirmed_login | awk '$1=="password"{print $2}'); load console < <(conf confirmed_login | awk '$1=="console"{print $2}'); load rootsudo < <(conf agent_root_sudo)
# take LIST SECONDS: use up the earliest unused time that is at most 1 s after, or 3 s before, the login. Not in a subshell.
take() { local -n arr="T_$1"; local i d; for i in "${!arr[@]}"; do [ -n "${TAKEN[$1:$i]:-}" ] && continue; d=$(( $2 - arr[i] )); if [ "$d" -ge -1 ] && [ "$d" -le 3 ]; then TAKEN[$1:$i]=1; return 0; fi; done; return 1; }
while read -r l; do
  [ -n "$l" ] || continue
  t="${l%%.*}"; when="$(date -u -d "@$t" '+%F %T')"; fp="$(grep -oE 'SHA256:[A-Za-z0-9+/]+' <<<"$l" | head -1)"; user="$(grep -oE ' for [^ ]+ from' <<<"$l" | awk '{print $2}')"
  if [ "$user" != root ]; then bad "login as another user ($user) at $when"; continue; fi
  if ! grep -q 'Accepted publickey' <<<"$l"; then
    if take password "$t"; then say "  note  password login at $when, which the founder confirmed"; NOTES=$((NOTES+1)); else bad "login without a key at $when"; fi
  elif [ "$fp" = "$AGENT" ]; then
    if take agent "$t"; then na=$((na+1))
    elif [ "$final" = 0 ] && [ "$t" -ge "$FROM_S" ] && [ "$t" -le "$TO_S" ]; then final=1; say "  note  one more setup-key login at $when. It must be the one that removed the key: compare it with the time you were given"; NOTES=$((NOTES+1))
    else bad "setup-key login at $when is not on the session list"; fi
  elif has_line "$fp" "$FOUNDER"; then nf=$((nf+1)); say "        founder key ending ${fp: -4} at $when"
  else bad "login with an unknown key at $when"; fi
done < <(grep 'Accepted ' <<<"$LOG")
listed=${#T_agent[@]}
if [ "$na" = "$listed" ]; then ok "all $na setup-key logins match the session list"; else bad "$na setup-key logins found, but the session list has $listed"; fi
if [ -n "$FINAL" ] && [ "$final" = 0 ] && ! has_line "$AGENT" "$KEYS"; then bad "the setup key is gone, but the login that removed it was not found"; fi
ok "$nf logins used the founder's three keys: check that you recognise the times above"
while read -r l; do
  [ -n "$l" ] || continue; t="${l%%.*}"; when="$(date -u -d "@$t" '+%F %T')"
  if take console "$t"; then say "  note  console login at $when, which the founder confirmed"; NOTES=$((NOTES+1)); else bad "console login at $when is not confirmed"; fi
done < <(journalctl --no-pager -q -o short-unix -t login 2>/dev/null | grep -E 'ROOT LOGIN|LOGIN ON')
# The rehearsal tested sudo as the operator user, and those lines stay in the log. They pass only before the cutoff. A
# root line passes only at a time listed as agent_root_sudo. A session line passes only with its own accepted command.
begin; so=0; nr=0; declare -A RUN=(); RE='^([0-9]+)\.[0-9]+ [^ ]+ (sudo|su)\[([0-9]+)\]: +(.*)$'
while read -r l; do
  [ -n "$l" ] || continue
  if [[ "$l" =~ $RE ]]; then
    t="${BASH_REMATCH[1]}"; tag="${BASH_REMATCH[2]}"; pid="${BASH_REMATCH[3]}"; m="${BASH_REMATCH[4]}"
    if [ "$tag" = sudo ] && [ "$t" -lt "$CUT_S" ]; then
      case "$m" in
        'operator : '*COMMAND=*) so=$((so+1)); RUN[$pid]=command; continue ;;
        'root : '*COMMAND=*) if take rootsudo "$t"; then nr=$((nr+1)); RUN[$pid]=command; continue; fi ;;
        'pam_unix(sudo:session): session opened '*) if [ "${RUN[$pid]:-}" = command ]; then RUN[$pid]=open; continue; fi ;;
        'pam_unix(sudo:session): session closed '*) if [ "${RUN[$pid]:-}" = open ]; then unset "RUN[$pid]"; continue; fi ;;
      esac
    fi
    bad "unexpected sudo or su line at $(date -u -d "@$t" '+%F %T')"
  else bad "a sudo or su log line could not be read"; fi
done < <(journalctl --no-pager -q -o short-unix -t sudo -t su 2>/dev/null)
if [ $((so + nr)) -gt 0 ]; then say "  note  before the cutoff, the rehearsal's operator user used sudo $so times and root used it $nr times (each root use is listed)"; NOTES=$((NOTES+1)); fi
group "no other sudo or su use"

say "3. Users, sudo and SSH keys"
U="$(awk -F: '$3==0 {print $1}' /etc/passwd | sort | paste -sd' ')"; if [ "$U" = root ]; then ok "only root has user ID 0"; else bad "users with ID 0: $U"; fi
SH="$(awk -F: '$7 ~ /sh$/ {print $1}' /etc/passwd | sort | paste -sd' ')"; if [ "$SH" = "root ubuntu" ]; then ok "only root and the image's ubuntu user have a shell"; else bad "users with a shell: $SH"; fi
P="$(awk -F: '$2 !~ /^[!*]/ {print $1}' /etc/shadow | sort | paste -sd' ')"; if [ "$P" = root ]; then ok "only root has a password (SSH refuses passwords)"; else bad "users with a usable or empty password: $P"; fi
G="$(getent group sudo adm admin wheel docker lxd disk shadow | awk -F: '$4!=""{print $1"="$4}' | sort | paste -sd' ')"; if has_line "$G" "$(conf allow_groups)"; then ok "privileged groups are as expected"; else bad "privileged groups: $G"; fi
begin
while read -r f; do if [ "$f" = /etc/sudoers.d/README ] || [ "$f" = /etc/sudoers ] || allowed "$f"; then :; else bad "unexpected sudo rule file: $f"; fi; done < <(find /etc/sudoers /etc/sudoers.d -type f 2>/dev/null); group "sudo rule files are as expected (setup removes the image's ubuntu rule)"
AK="$(find / -xdev \( -name 'authorized_keys' -o -name 'authorized_keys2' \) -type f -size +0 -not -path '/usr/share/*' 2>/dev/null | sort | paste -sd' ')"
if [ "$AK" = /root/.ssh/authorized_keys ]; then ok "SSH keys are only in root's file"; else bad "authorized_keys files with content: $AK"; fi
# Show each founder key's label, so the founder can tell whose device it is without trusting expected.conf.
while read -r _ fp rest; do if has_line "$fp" "$FOUNDER"; then c="$(sed -E 's/ ?\([A-Z0-9-]+\)$//' <<<"$rest" | tr -cd '[:alnum:] ._@:+-')"; case "$c" in ''|'no comment') c='(no label)' ;; esac; say "        founder key ending ${fp: -4}: $c"; fi; done < <(ssh-keygen -lf /root/.ssh/authorized_keys 2>/dev/null)
if [ "$KEYS" = "$(sort <<<"$FOUNDER")" ]; then ok "root accepts exactly the founder's three keys"; elif has_line "$AGENT" "$KEYS"; then bad "the temporary setup key has not been removed"; else bad "root's SSH keys are not exactly the founder's three"; fi
begin; C="$(sshd -T 2>/dev/null)"
for w in 'passwordauthentication no' 'kbdinteractiveauthentication no' 'permitemptypasswords no' 'authenticationmethods publickey' 'authorizedkeyscommand none' 'trustedusercakeys none' 'authorizedprincipalscommand none' 'authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2' 'forcecommand none' 'port 22'; do has_line "$w" "$C" || bad "SSH setting is not '$w'"; done
while read -r f; do allowed "$f" || bad "SSH settings file changed or unknown: $f"; done < <(find /etc/ssh -type f \( -name '*.conf' -o -name sshd_config \) 2>/dev/null | unowned)
has_line "$(sha256sum /etc/ssh/sshd_config | cut -d' ' -f1) /etc/ssh/sshd_config" "$(conf allow_file)" || bad "/etc/ssh/sshd_config is not the reviewed file"
group "SSH settings in effect and SSH settings files are as expected"

say "4. Things that start by themselves"
[ -e /etc/ld.so.preload ] && bad "/etc/ld.so.preload exists" || ok "no /etc/ld.so.preload"
[ -e /etc/rc.local ] && bad "/etc/rc.local exists" || ok "no /etc/rc.local"
[ -n "$(find /var/spool/cron -type f 2>/dev/null)" ] && bad "a user has a cron table or at job" || ok "no user cron tables or at jobs"
begin
while read -r f; do allowed "$f" || bad "unexpected startup or profile file: $f"; done < <(
  { find /etc/cron.d /etc/cron.hourly /etc/cron.daily /etc/cron.weekly /etc/cron.monthly /etc/systemd /run/systemd/system /run/systemd/generator /usr/local/lib/systemd /usr/lib/systemd /etc/init.d /etc/profile.d /etc/update-motd.d /etc/udev/rules.d /run/udev/rules.d /etc/modules-load.d /etc/modprobe.d /etc/sysctl.d /etc/cloud /var/lib/cloud/scripts /var/lib/cloud/handlers /var/lib/cloud/seed /etc/ld.so.conf.d /etc/networkd-dispatcher /etc/network /etc/netplan /etc/apt /etc/pam.d /etc/security /etc/xdg/autostart /etc/kernel /etc/initramfs-tools /root/.config /home/*/.config /etc/grub.d /etc/default -type f
    find /var/lib/cloud/instances -type f \( -name 'user-data*' -o -name 'vendor-data*' -o -name 'cloud-config.txt' -o -name 'obj.pkl' -o -path '*/scripts/*' -o -path '*/boothooks/*' -o -path '*/handlers/*' \)
    ls -d /etc/crontab /etc/anacrontab /etc/profile /etc/bash.bashrc /etc/environment /etc/ld.so.conf /etc/modules /root/.bashrc /root/.profile /root/.bash_profile /root/.bash_login /root/.bash_logout /root/.bash_aliases /root/.ssh/rc /root/.ssh/environment /etc/ssh/sshrc /home/*/.bashrc /home/*/.profile /home/*/.bash_profile /home/*/.bash_logout; } 2>/dev/null | unowned)
group "startup, timer, login and profile files are as expected"
begin
while read -r l; do t="$(readlink -f "$l")"; case "$t" in /usr/lib/systemd/*|/lib/systemd/*|/dev/null|/run/systemd/*|/snap/*) ;; *) bad "systemd link points outside the system folders: $l" ;; esac; done < <(find /etc/systemd /run/systemd/system -type l 2>/dev/null); group "systemd links point to system folders"

say "5. Programs and files"
M="$(dpkg --verify 2>&1)"; MC="$(grep -c . <<<"$M")"; if [ "$MC" = 0 ]; then ok "no installed package file has changed (dpkg --verify)"; else while read -r l; do f="${l##* }"; if [ -f "$f" ] && allowed "$f"; then :; else bad "package check: $l"; fi; done <<<"$M"; fi
SU="$(find / -xdev -type f \( -perm -4000 -o -perm -2000 \) -not -path '/snap/*' 2>/dev/null | unowned)"; if [ -z "$SU" ]; then ok "every SUID or SGID program belongs to a package"; else while read -r f; do bad "unknown SUID or SGID file: $f"; done <<<"$SU"; fi
CAP="$(find / -xdev -type f -not -path '/snap/*' -print0 2>/dev/null | xargs -0 getcap 2>/dev/null | sed 's/ .*//' | unowned)"; if [ -z "$CAP" ]; then ok "every program with special capabilities belongs to a package"; else while read -r f; do bad "unknown file with capabilities: $f"; done <<<"$CAP"; fi
LO="$(find /usr/local /opt /srv /boot /usr/bin /usr/sbin /usr/lib /usr/libexec /dev/shm /tmp /var/tmp -type f 2>/dev/null | grep -vE '^/boot/(initrd\.img-|grub/)|^/usr/lib/modules/[^/]+/modules\.|/__pycache__/[^/]+\.pyc$' | unowned | while read -r f; do skip "$f" || allowed "$f" || echo "$f"; done)"
if [ -z "$LO" ]; then ok "no unknown files in the program, kernel, /usr/local, /opt, /srv or temporary folders"; else while read -r f; do bad "unknown file: $f"; done <<<"$LO"; fi
CH="$(find /etc /root /home /usr /opt /srv /boot /var/lib /var/spool /var/www -xdev -type f -newerct "@$((BOOT_S + 600))" 2>/dev/null | unowned | while read -r f; do skip "$f" || allowed "$f" || echo "$f"; done)"
if [ -z "$CH" ]; then ok "no unexplained file has changed since 10 minutes after the first boot"; else while read -r f; do bad "changed since the reinstall: $f"; done <<<"$CH"; fi

say "6. What is running and listening"
EX="$(for d in /proc/[0-9]*; do readlink "$d/exe" 2>/dev/null; done | sort -u | grep -v '^/snap/')"
PR="$( { grep ' (deleted)$' <<<"$EX"; grep -v ' (deleted)$' <<<"$EX" | unowned; } | grep . )"
if [ -z "$PR" ]; then ok "every running program belongs to a package"; else while read -r f; do bad "running program is unknown or was deleted: $f (after an update, reboot and run this again)"; done <<<"$PR"; fi
HID=0; for d in /proc/[0-9]*; do E1="$(cat "$d/environ" 2>/dev/null | tr '\0' '\n')"; if grep -q '^LD_PRELOAD=.' <<<"$E1"; then HID=$((HID+1)); fi; done; if [ "$HID" = 0 ]; then ok "no process uses LD_PRELOAD"; else bad "$HID processes use LD_PRELOAD"; fi
LI="$(ss -tulnH | awk '{print $1, $5}' | sed -E 's/%[a-z0-9]+//' | grep -vE ' (127\.|\[::1\])' | sed -E 's/^([a-z]+) .*:([0-9]+)$/\1 \2/' | sort -u | paste -sd';')"; if has_line "$LI" "$(conf allow_listen)"; then ok "only the expected ports are open beyond the server itself ($LI)"; else bad "open ports beyond the server itself: $LI"; fi
F="$(ufw status verbose 2>/dev/null)"; R="$(grep -E ' (ALLOW|LIMIT|DENY|REJECT) ' <<<"$F" | sed -E 's/ +# .*//; s/ +/ /g; s/ $//' | sort | paste -sd';')"
if grep -q '^Status: active' <<<"$F" && grep -q '^Default: deny (incoming)' <<<"$F" && has_line "$R" "$(conf allow_firewall)"; then ok "the firewall is on and lets in only SSH"; else bad "the firewall is not as expected: $R"; fi
KT="$(cat /proc/sys/kernel/tainted)"; if [ "$KT" = 0 ]; then ok "the kernel has no unsigned or forced modules"; else bad "the kernel is marked as changed (tainted=$KT)"; fi

say ""
say "Limits: this check runs on the server it checks. Someone who had root could hide from it."
say "Full report: $REPORT"
if [ ${#FAILS[@]} = 0 ]; then say "ALL CHECKS PASSED"; exit 0; fi
say "FAILED: ${#FAILS[@]} check(s). Stop, and do not run setup. Report the lines below."
for f in "${FAILS[@]}"; do say "  - $f"; done
exit 1
