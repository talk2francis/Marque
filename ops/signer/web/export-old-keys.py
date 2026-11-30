#!/usr/bin/env python3
"""Run on the web server:   python3 -I export-old-keys.py LIST RECIPIENT_FILE OUTPUT

Encrypts the listed old keys to the age key of the signing host's old-key store. That key is used for nothing else.
RECIPIENT_FILE holds its public half (age1...). LIST has one "name folder" per line. From each folder it takes the one
password line and the one encrypted keystore, and nothing else. "charters-session-master FILE" takes only that one
setting from FILE. The data goes straight from memory to age: no unencrypted copy is saved, and nothing secret is
printed or passed as an argument.
"""
import io, json, os, re, subprocess, sys, tarfile

def stop(m):
    print(f'FAIL: {m}'); sys.exit(1)

if len(sys.argv) != 4: stop('usage: export-old-keys.py LIST RECIPIENT_FILE OUTPUT')
listing, recipient, out = sys.argv[1:]
if os.path.exists(out): stop(f'{out} already exists')
pub = open(recipient).read().strip()
if not re.fullmatch(r'age1[02-9ac-hj-np-z]{58}', pub): stop('the recipient is not one age public key')
os.umask(0o077)
files, names = [], []
for line in open(listing):
    line = line.split('#')[0].strip()
    if not line: continue
    m = re.fullmatch(r'([a-z][a-z0-9-]{1,40}) (/\S+)', line)
    if not m or m[1] in names: stop('the list has a bad or repeated line')
    name, d = m[1], m[2]
    if name == 'charters-session-master':
        hits = re.findall(r'^CHARTERS_SESSION_MASTER=(0x[0-9a-fA-F]{64})$', open(d).read(), re.M)
        if len(hits) != 1: stop('expected exactly one Charter session master')
        names.append(name); files.append((f'{name}/secret', (hits[0] + '\n').encode()))
        print(f'  {name} secret')
        continue
    env = [l for l in open(f'{d}/.env.local').read().splitlines() if re.match(r'WALLET_PASSWORD=.+', l)]
    if len(env) != 1: stop(f'{name}: expected exactly one password line')
    ks = [f for f in os.listdir(f'{d}/wallets') if f.endswith('.json')]
    if len(ks) != 1: stop(f'{name}: expected exactly one keystore')
    raw = open(f'{d}/wallets/{ks[0]}', 'rb').read()
    address = json.loads(raw).get('address', '').lower().removeprefix('0x')
    if not re.fullmatch(r'[0-9a-f]{40}', address): stop(f'{name}: the keystore has no address')
    names.append(name)
    files += [(f'{name}/.env.local', (env[0] + '\n').encode()), (f'{name}/wallets/0x{address}.json', raw)]
    print(f'  {name} 0x{address}')
if not names: stop('the list is empty')
r, w = os.pipe()
os.write(w, (pub + '\n').encode()); os.close(w)
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
age = subprocess.Popen(['age', '-R', f'/dev/fd/{r}'], stdin=subprocess.PIPE, stdout=fd, pass_fds=[r])
os.close(r); os.close(fd)
try:
    with tarfile.open(fileobj=age.stdin, mode='w|') as t:
        for path, data in files:
            i = tarfile.TarInfo(path); i.size = len(data); i.mode = 0o400
            t.addfile(i, io.BytesIO(data))
    age.stdin.close()
except BrokenPipeError:
    pass
if age.wait() != 0:
    os.unlink(out); stop('encryption failed')
print(f'PASS: {len(names)} keys encrypted for the signing host in {out}')
