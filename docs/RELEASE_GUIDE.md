# Release guide: put a merged fix live

This guide is for Marque's backup maintainer. It explains how to put a change that is already merged into `main` live on `marque.trade`. You can ask your AI assistant to explain each command before you run it.

A release takes about an hour, and most of that is the build. **The site stays up.** The new version is built and checked next to the current one, and visitors move to it only if the checks pass. If they fail, the current version stays live.

## Stop first if any of these is true

- **The change touches the database** (a new file in `packages/db/drizzle/`), **contracts, keys, payments, `ops/signer/`, `apps/worker/` or `agents/`.** This guide covers website changes only. Ask Francis.
- **It's between 02:30 and 05:30 Lagos time.** The nightly backup is running. Start a release at least an hour before this, too.
- **Another release is running,** or someone is fixing an incident.
- **The checks on `main` aren't green.**

**Never** paste a password, key or token into a chat or your AI assistant. Never open `/root/.marque`. Don't run `pm2 restart all`, `git reset` or `git clean`, or change a file on the server by hand. If a step fails, stop: don't try to force it.

## 1. Check that the change is merged and its checks passed

On GitHub:

1. Open your pull request. It must say **Merged**. Copy the 7-character ID of the merge commit, shown near the end of the page, like `1561d41`.
2. Open **Commits** on `main`. Your merge commit must be the **newest** one, with a green tick. If it isn't the newest, someone else's change would go live too. Ask Francis first. If its checks are still running, wait.

Post in Marque Ops: the pull request link, the commit ID, and "starting release" with the time.

## 2. Log in to the web server

Use your own login and your own key:

```
ssh YOUR_NAME@WEB_SERVER
```

**You should see** your own user name. Start `screen`, so the release keeps going if your connection drops. Press Enter if it shows a welcome page:

```
screen
```

To get back to it after a disconnect, log in again and run `screen -r`.

Deploys run as root, so switch to root. It asks for **your own** password:

```
sudo -i
cd /root/marque
```

## 3. Check the server before you change anything

```
bash scripts/deploy-web.sh --status
git status --short --untracked-files=no
df -h / | tail -1
free -h
```

**You should see:**
- `live` and a port, either `:3200` or `:3201`. **Write down this port, and the 7-character ID beside its slot.** This is the version you would go back to. The other slot should be `stopped`. If it says `online`, the last release may still be finishing: wait 10 minutes and check again.
- nothing at all from `git status`. If it lists any file, **stop**: someone changed the code on the server.
- less than `85%` disk use, and at least `2.0Gi` **available** memory (the last number on the `Mem:` line).

Download the latest code without using it yet, and check what would go live:

```
git fetch origin
git log --oneline HEAD..origin/main
git diff --stat HEAD origin/main
```

**You should see** your change and no other change that isn't live yet. If `packages/db/drizzle/` or anything else from the stop list appears, **stop** and ask Francis.

## 4. Update the code

```
git merge --ff-only origin/main
git log --oneline -1
```

**You should see** your merge commit's ID. If Git says it can't fast-forward, **stop**. Don't use `git reset`.

## 5. Build it, check it and switch to it

```
set -o pipefail
bash scripts/deploy-web.sh 2>&1 | tee /root/release-$(date +%Y%m%d-%H%M).log
```

**This takes about 40 to 60 minutes,** and it says little while it builds. Don't start anything else on the server or restart any service.

**You should see** these, in this order, with other lines between them:

1. `building (memory capped)`
2. `staging release`
3. a list of pages, each beginning with `200`
4. `caddy now routes marque.trade to` and a port
5. another list of pages, each beginning with `200`
6. **`deployed YOUR_COMMIT on :PORT`**

**Only the last line means it worked.** If you don't see it:

| What you see | What it means |
|---|---|
| `candidate failed its health check; live ... untouched` | The old version is still live. Don't try again yet |
| `candidate failed verify-candidate ... live ... untouched` | The old version is still live. Don't try again yet |
| `public smoke failed ... switching back` | A check failed after the switch, so it tried to go back to the old version. Do step 6 **straight away** |
| `release ... already exists` | This commit has already been built. Don't delete anything. Ask Francis |
| It stopped for any other reason | Check which version is live with `--status`, then do step 6 |

For any of these, save the last 20 lines. **Post what happened in Marque Ops, without secrets.** The log's file name is in the first line the script prints.

## 6. Check the live site

On the server:

```
bash scripts/deploy-web.sh --status
for p in / /register /api/health /status; do curl -s -o /dev/null -w "%{http_code} $p\n" -m 20 https://marque.trade$p; done
```

**You should see** the new port as `live`, with your commit ID beside its slot, and `200` four times.

Then check these in your browser:

| Check | What you should see |
|---|---|
| `https://marque.trade` | The home page loads normally, on a computer and a phone |
| `https://marque.trade/api/health` | It loads, with no error |
| `https://marque.trade/status` | It loads, with **no new problem** since before the release |
| **The change itself** | Follow the check in the issue or pull request |

A page can take a minute to show the new version. Reload it once. For a few minutes, `--status` may show both slots as `online`. That's normal. The old one stops by itself about 5 minutes after the switch.

**When every check passes, post in Marque Ops:** the commit, the start and finish times, and the result of each check. In a drill, write them in the drill record too. The release is finished when **all** the checks pass, not when the script ends.

## 7. If the new version is broken: go back

If a page doesn't load, or the site doesn't work properly, go back first and find out why later:

```
cd /root/marque
bash scripts/deploy-web.sh --rollback
```

**You should see** `rolled back to` and the ID you wrote down in step 3. Then do step 6 again, but expect the **old** version. If the rollback fails, or the site still doesn't work, treat it as an incident. Follow your incident steps and contact Francis straight away.

**The rollback changes only the running site. The code on `main`, and the copy on the server, still have the change.** Don't deploy again until a new pull request fixes or undoes it and has been merged. Say in Marque Ops that a rollback happened and why, so nobody puts the same change live again.

## 8. Finish

1. Keep the log. Never delete or change it.
2. Type `exit` to leave root, `exit` again to close `screen`, and `exit` once more to log out.
3. If anything in this guide was wrong or unclear, write it down. In a drill, put it in the drill record.
