# Restore guide: bring Marque back on a new server

This guide is for Marque's backup maintainer. It turns an encrypted backup and the public code into a working, **read-only** copy of Marque at `drill.marque.trade`. You don't need to have run a server before. Ask your AI assistant to explain each command before you run it.

**Target: under 4 hours.** The script itself took about 8 minutes on 30 November 2026. Downloading and uploading the backup takes longer. Each is about 1.3 GB.

## Three rules

1. **Your backup key never leaves your computer.** It's the file you made with `age-keygen`. Never upload it, and never paste it into a chat, an AI assistant or the drill server. You decrypt the backup on your own computer.
2. **Keep the decrypted backup private.** It's a copy of Marque's database. It goes only to the drill server, and you delete your own copy at the end.
3. **If something looks wrong, stop.** The script deletes nothing. If it stops with `FAIL`, save the last 20 lines. Then use a new server for the next try, because the script refuses to run twice on the same one.

Drill mode starts only the website, its cache, its databases and a web server. **It starts no workers, alerts, backups, sellers or keeper, and has no signing or wallet key.** It needs no passwords or API keys from Marque. It makes its own.

## What you need

| What | Details |
|---|---|
| Your computer | 5 GB free, `age` installed, and a terminal with `ssh` and `scp`. Windows PowerShell, macOS and Linux all work |
| Your backup key | `marque-backup.key`, only on your computer and in your own backup |
| Your server key | Your SSH key, the one whose file ending `.pub` you sent Francis |
| The Marque Recovery folder | Shared with you in Google Drive, read-only |
| Namecheap | Access to DNS for `marque.trade` |
| A drill server | Ask Francis in Marque Ops to approve its cost first |

**The drill server:** rent a new **Ubuntu 24.04** server from any provider that rents by the hour.
- **At least 4 CPU cores, 8 GB of memory and 80 GB of disk.** It must be Intel or AMD, not ARM.
- A public IPv4 address.
- Add your SSH public key when you create it.
- Use a server made only for this drill, never one that has anything else on it.

## Before you start the clock

In the Marque Recovery folder, open `RECOVERY.txt`. It lists:
- the two backup files, ending `.sql.gz.age`, and their SHA-256 values;
- the script, `restore-new-host.sh`;
- the **commit ID**, 40 letters and numbers. It's the exact version of the code that this script belongs with.

In the commands below, replace:
- `SERVER_IP` with your drill server's address;
- `COMMIT_ID` with the commit ID from `RECOVERY.txt`;
- `DATE` with the date and time in the backup file names, like `20261201T021701Z`.

Now write the start time in part C of the drill record.

## Step 1: Download the backup (your computer)

1. Make a new folder called `marque-drill`.
2. Download these four files into it: `marque-DATE.sql.gz.age`, `charters-DATE.sql.gz.age`, `restore-new-host.sh` and `RECOVERY.txt`. Google Drive may say it can't scan the large file for viruses. That's because of its size.
3. Open a terminal in that folder and check the files.

On macOS or Linux:

```
shasum -a 256 marque-DATE.sql.gz.age charters-DATE.sql.gz.age restore-new-host.sh
```

On Windows PowerShell:

```
Get-FileHash marque-DATE.sql.gz.age, charters-DATE.sql.gz.age, restore-new-host.sh | Format-List
```

**You should see** the same three SHA-256 values as in `RECOVERY.txt`. Capital letters don't matter. If any value differs, download that file again. If it still differs, stop and say so in Marque Ops.

## Step 2: Decrypt the backup (your computer)

Replace `PATH_TO_KEY` with where you keep `marque-backup.key`. If the path has spaces, put it in quotes.

```
age -d -i PATH_TO_KEY -o marque-DATE.sql.gz marque-DATE.sql.gz.age
age -d -i PATH_TO_KEY -o charters-DATE.sql.gz charters-DATE.sql.gz.age
```

**You should see** nothing at all, and two new files ending `.sql.gz`. `no identity matched any of the recipients` means the backup wasn't encrypted to your key. Stop and say so in Marque Ops.

## Step 3: Check the server and copy the files

Log in:

```
ssh root@SERVER_IP
```

The first time, SSH asks about a fingerprint. If your provider's website shows one, check that it matches. Type `yes`.

**Some providers give you a user such as `ubuntu` instead of `root`.** If so, log in as that user, use that name instead of `root` in every `ssh` and `scp` command below, and run `sudo -i` after each login. In this step, run the `install` command as that user, **before** `sudo -i`. In step 4, move the uploaded files into a root-owned private folder (`/root/restore-files`) with `sudo install -d -m 700 /root/restore-files && sudo install -m 600 /home/ubuntu/restore-files/*.sql.gz /root/restore-files/` before running the restore script.

On the server, run:

```
lsb_release -ds; uname -m; nproc; free -g | grep Mem; df -h / | tail -1
```

**You should see** `Ubuntu 24.04`, `x86_64`, `4` or more, at least `7` as the first number after `Mem:`, and at least `50G` free (the fourth value on the last line). Then make a private folder for the files, and leave:

```
install -d -m 700 ~/restore-files
exit
```

Back on **your computer**, copy the three files. This can take a while:

```
scp marque-DATE.sql.gz charters-DATE.sql.gz restore-new-host.sh root@SERVER_IP:restore-files/
```

**You should see** each file reach `100%`. Never copy your key file.

## Step 4: Run the restore (the server)

Log in again with `ssh root@SERVER_IP`, then start `screen`. If your connection drops, the restore keeps going:

```
screen
```

Press Enter if it shows a welcome page. If `screen` isn't found, run `apt-get update && apt-get install -y screen`, then try again. If you get disconnected, log in again and run `screen -r`.

Now lock permissions on the drill folder and archives (must be real files owned by `root`, not links, and unreadable by other users), then run the script. The second part also saves what it prints:

```
cd /root/restore-files
chown root:root /root/restore-files /root/restore-files/*.sql.gz
chmod 700 /root/restore-files
chmod 600 /root/restore-files/*.sql.gz
bash restore-new-host.sh --drill --in /root/restore-files --commit COMMIT_ID 2>&1 | tee /root/restore-log.txt
```

It takes 10 to 30 minutes, depending on the server. **The main database and the website build take the longest, and print nothing while they work.**

**You should see** each step with its time, in this order:

1. `checks passed`
2. `installed Postgres, Redis, git and build tools. The firewall is on`
3. `installed Node` and `pnpm`
4. `cloned the public code at` and your commit ID
5. `made the settings file, the database logins and two empty databases`
6. `restored the Charters database`
7. `restored the main database`, then row counts. `agent` should be in the hundreds of thousands, and `probe` in the millions
8. `installed the locked packages`
9. `built the website`
10. `the website answers on this server`
11. `Caddy is serving https://drill.marque.trade`
12. `Marque services running:` with exactly three: `marque-restore-caddy`, `marque-restore-edge` and `marque-restore-web`
13. `TOTAL`, with the seconds it took
14. **`PASS: the read-only drill copy is running. No worker, alert or signing service was started.`**

**In the drill record, write the time you saw line 7 under "Database restored at".** If it says `FAIL`, read the reason with your AI assistant. Don't edit the script. See "If something goes wrong" below.

Keep `restore-log.txt`. It goes with the drill record.

## Step 5: Point drill.marque.trade at the server (Namecheap)

1. Log in to Namecheap and open **Domain List**. Next to `marque.trade`, choose **Manage**, then **Advanced DNS**.
2. Choose **Add new record** and enter:

   | Type | Host | Value | TTL |
   |---|---|---|---|
   | A Record | `drill` | `SERVER_IP` | 1 min, or the shortest offered |

3. Save it. **Don't change any other record.** The others keep the real site running.
4. On your computer, check it every few minutes until it shows your server's address:

```
nslookup drill.marque.trade
```

The server then gets its HTTPS certificate by itself. If the site still shows a certificate error after 10 minutes, run `systemctl restart marque-restore-caddy` on the server, then wait 2 more minutes.

## Step 6: Check the copy

On the server, show the site's password:

```
cat /root/restore/site-password.txt
```

In your browser, open `https://drill.marque.trade`. The user name is `marque`. Check these four:

| Check | What you should see |
|---|---|
| The home page | It loads, with a padlock |
| `/register` | The agents are listed |
| `/status` | It loads. **Some parts will look out of date or stopped. That's correct:** no workers are running |
| `/api/health` | It loads, with no error |

**When all four are right, write the time under "Site healthy at" in the drill record.**

Next, check that the copy refuses changes. On your computer, run this (on Windows, type `curl.exe` instead of `curl`):

```
curl -i -X POST https://drill.marque.trade/api/health
```

**You should see** `403` and `This is a read-only copy for a drill.`

Check that it asks for the password:

```
curl -I https://drill.marque.trade
```

**You should see** `401`.

Last, check that nothing else of Marque's is running. On the server:

```
systemctl list-units 'marque*' --no-pager
pgrep -af 'apps/worker|/agents/' || echo "no workers or sellers are running"
```

**You should see** the same three services as in step 4, then `no workers or sellers are running`.

Take a screenshot of each check, without the password, and post the result in Marque Ops.

**Don't connect a wallet to the drill site.** Its server refuses changes, but a wallet connected in your browser can still send real transactions.

## Step 7: Destroy everything

Do all of this, even if the drill failed.

1. On your computer, download the log (`scp root@SERVER_IP:/root/restore-log.txt .`). If you log in as another user, first run `sudo install -m 600 -o YOUR_USER /root/restore-log.txt /home/YOUR_USER/restore-log.txt` on the server, then download `restore-log.txt` as that user. Open it and check that it's complete. It should have no password in it.
2. **Destroy the server in your provider's control panel.** Turning it off isn't enough. Delete any snapshots, backups or extra disks made from it, and check that nothing is still being billed.
3. In Namecheap, delete only the `drill` A record. Check it with `nslookup drill.marque.trade`. After a few minutes, it should show no address.
4. On your computer, delete the `.sql.gz` and `.sql.gz.age` files, then empty the bin. **Keep your key file, the log and your screenshots.** Don't keep a copy of the site's password.
5. Write the times in part C: server destroyed, DNS record removed, local copies deleted, and the total time. Post them in Marque Ops.

## If something goes wrong

| What you see | What to do |
|---|---|
| `Permission denied (publickey)` | Use the user name your provider gives. If needed, point to your key: `ssh -i PATH_TO_SERVER_KEY root@SERVER_IP` |
| `must hold exactly one` ... | Check the files in `/root/restore-files`. If some are missing, copy them again |
| `is damaged or was not decrypted` | Repeat step 2, then copy that file again |
| `is already here. Use a new server` | The script has already run on this server. Create a new one and start again from step 3 |
| `this script is not the copy in commit` ... | Use the script and the commit ID from the same `RECOVERY.txt` |
| `at least 8 GB of memory` or `at least 50 GB of free disk` | The server is too small. Create a bigger one |
| A download fails, or a hash check says `FAILED` | Create a new server and try once more. If it fails again, stop and say so in Marque Ops |
| `the website did not build` | Save the lines it printed and `/root/restore/build.log`. Then try once more on a new server |
| The browser shows a certificate error | Check the DNS record, wait 10 minutes, then restart Caddy as in step 5 |
| Anything you don't understand | Stop and save what's on the screen. **In a drill, write down the problem:** it counts as a result. Don't guess |

Put every problem in part C, even if you fixed it. Finding them is the point of the drill.

## What this drill does not prove

- **It doesn't restore payments or signing.** The keys stay on a separate server that this guide never uses.
- **It isn't a full replacement for the live site.** A real rebuild needs new passwords and keys, plus the background services. Francis does that with the same script, in `--rebuild` mode.
- **The newest data may be missing.** Backups run once a night, so up to about 24 hours of data can be missing.

## For the website rebuild (`--rebuild`)

Only for a planned rebuild. `--rebuild` uses the same steps, with three differences:
- It needs a new settings file in which **every password, API key and secret is new**. Each line is a plain `NAME=value`, without quotes. It refuses signing keys and wallet passwords.
- The firewall allows only SSH. The site answers only on the server itself, so it can be checked before going live.
- It starts no workers, alerts or backups, and it doesn't install Caddy. **Going live is a separate set of reviewed steps.** They aren't written yet.
