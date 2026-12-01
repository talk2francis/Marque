# Shared by setup.sh and the commands in bin/. Every caller sets its own "set" options first.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
unset LD_PRELOAD LD_LIBRARY_PATH BASH_ENV ENV NODE_OPTIONS NODE_PATH
umask 022
ETC=/etc/marque-signer OPT=/opt/marque-signer VAR=/var/lib/marque-signer
NODE=$OPT/node/bin/node
die() { echo "FAIL: $*"; exit 1; }
[ "$(id -u)" = 0 ] || die "this must run as root"
# services COLUMN...: prints the chosen columns of services.conf, without comments.
services() { local f="$ETC/services.conf" c; c="$(IFS=,; echo "$*")"; awk -v c="$c" 'BEGIN{n=split(c,a,",")} /^[ \t]*(#|$)/{next} {s=$a[1]; for(i=2;i<=n;i++) s=s" "$a[i]; print s}' "$f"; }
# service_ok NAME: true only for a name that is exactly in the list.
service_ok() { local s; while read -r s; do [ "$s" = "$1" ] && return 0; done < <(services 1); return 1; }
# dumps_off: true only if a crashing process cannot leave a dump, which could hold a key.
dumps_off() { [ "$(cat /proc/sys/kernel/core_pattern)" = '|/bin/false' ] && [ "$(cat /proc/sys/fs/suid_dumpable)" = 0 ]; }
# as_user USER COMMAND...: no login shell, no root environment, no extra groups, no way to gain privileges.
as_user() { local u="$1"; shift; setpriv --reuid="$u" --regid="$u" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all env -i PATH="$OPT/node/bin:/usr/bin:/bin" HOME="$VAR/home/$u" LC_ALL=C "$@"; }
