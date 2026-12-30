# Putting the new website live on raivanglobal.com

Steps you do by hand, **in this order**. No DNS change is needed. Stages 1 to 5 change nothing
visitors can see. The server is `189.72.181.45`.

**How it works.** Your colleague pushes to the public website repo. GitHub tests and builds it and
puts the finished files on a branch called `published`. Every 5 minutes our server looks at that
branch, downloads the files, checks them and swaps them in. Caddy (the program that answers
visitors) shows them. The server never runs anything from that repo, and the repo holds no key.

On the server, run commands from `~/app`, with this shorthand (set it in each new session):

```bash
alias dc='docker compose --env-file .env.docker -f docker-compose.yml -f docker-compose.prod.yml'
```

## Stage 0. Before you start

1. **This repo is public for now** (your decision, 2026-12-30; MASTER.md N33). So never put a
   password, a key or a filled-in `.env.docker` in it. Those stay on the server and in your password
   manager.
   - **Check:** on your Mac, `git status` does not list any `.env` file.
2. **Finish the audit site checks** (step 11 of [AUDIT_DOMAIN_MOVE.md](AUDIT_DOMAIN_MOVE.md)).
3. **Give your colleague access to the website repo only.** Website repo → Settings →
   Collaborators → Add people → role **Write**. Add them as an **outside collaborator**. Do **not**
   invite them to the `ai-borne` organisation: every member can read all its repos, this one included.
   - **Check:** this repo → Settings → Collaborators lists only you.

## Stage 1. Deploy the waiting updates (a separate step)

The package updates and the pnpm switch are merged but not live. Put them live **before merging the
website pull request**, so that if something breaks you know which change did it.

1. Server: `cd ~/app && ./deploy/backup.sh && cat .shipped-rev`. **Write that value down**
   (expected to start with `a41d9a9`).
   - **Check:** a line with the date and `OK:`, and no `ERROR` or `WARNING`.
2. Mac, in this repo:
   ```bash
   git switch main && git pull && git log -1 --oneline     # expect 1154269
   deploy/ship.sh deploy@189.72.181.45 --dry-run           # read the list of files it would delete
   deploy/ship.sh deploy@189.72.181.45
   ```
   If the first line shows something newer than `1154269`, run `git switch --detach 1154269` first.
3. Server:
   ```bash
   dc run --rm --build migrate      # expect "No pending migrations to apply"
   dc up -d --build
   ```
   - **Check:** `dc ps` shows every service running or healthy.
     `curl -s https://audit.raivanglobal.com/api/health -o /dev/null -w '%{http_code}\n'` prints `200`.
     Then sign in, open an admin page, answer one self-check question and open one report PDF.
   - **Undo:** Mac: `git switch --detach <value you wrote down> && deploy/ship.sh deploy@189.72.181.45 && git switch main`.
     Server: `dc up -d --build`.

Leave it for a day if you can.

## Stage 2. Merge the website pull request

Merge the pull request in `ai-borne/raivanglobal-website`, then open that repo's **Actions** tab.

- **Check:** the newest run on `main` is green, and the branch list now has `published`, which
  contains `index.html` and `assets`.
- **Undo:** the pull request page → Revert. Nothing on our server uses it yet.

## Stage 3. Prepare the server

```bash
ssh deploy@189.72.181.45
cd ~/app && ./deploy/backup.sh && cat .shipped-rev     # write this value down again
cp -p .env.docker .env.docker.pre-website
mkdir -p ~/website
nano .env.docker
```

Add these three lines under `RETIRED_DOMAIN`. Leave `RETIRED_DOMAIN` itself: undo needs it.

```
WEBSITE_DOMAIN=raivanglobal.com
WEBSITE_MODE=redirect
ENQUIRY_TO=contact@raivanglobal.com
```

- **Check:** `grep -E '^(WEBSITE_|ENQUIRY_)' .env.docker` shows exactly those three lines, and
  `ls -ld ~/website` shows `deploy deploy`.
- **Undo:** `cp -p .env.docker.pre-website .env.docker`

## Stage 4. Deploy the new version, with the website still switched off

1. Merge the pull request in this repo. Mac:
   ```bash
   git switch main && git pull
   deploy/ship.sh deploy@189.72.181.45 --dry-run
   deploy/ship.sh deploy@189.72.181.45
   ```
2. Server. The first line fetches the website; the second only checks Caddy's settings. **If either
   shows an error, stop**: nothing has changed for visitors.
   ```bash
   cd ~/app
   python3 -I deploy/website_sync.py                       # expect "OK: website version … is live"
   dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile    # "Valid configuration"
   dc up -d --build
   dc up -d --force-recreate caddy
   ```
   "is live" here means "is the version Caddy will use". Visitors do not see it until stage 6.

- **Check:** `dc ps` is all running or healthy. The audit site opens and you can sign in.
  `curl -sI https://raivanglobal.com/ | grep -i location` still shows the audit address.
- **Undo:** Mac: `git switch --detach <value from stage 3> && deploy/ship.sh deploy@189.72.181.45 && git switch main`.
  Server: `dc up -d --build && dc up -d --force-recreate caddy`.

## Stage 5. Look at it privately, before visitors can

1. Mac, in a new terminal window; leave it open while you look:
   ```bash
   ssh -L 8081:127.0.0.1:8081 deploy@189.72.181.45
   ```
2. Open **http://localhost:8081** on your Mac. This is the new site, through your own SSH login.
   Scroll to the end, open the Privacy panel and press **Sign in**.
   The form will say "This did not send" here. That is right: it only accepts raivanglobal.com.
3. Send a **test enquiry** from the server. Put your own email address in `contact`:
   ```bash
   curl -s http://127.0.0.1:8081/api/enquiry \
     -H 'Host: raivanglobal.com' -H 'Origin: https://raivanglobal.com' \
     -H 'Content-Type: application/json' \
     -d '{"name":"Test enquiry","contact":"you@example.com","kind":"private"}'
   ```

- **Check:** it prints `{"ok":true}`, and "Consultation request: Test enquiry" arrives at
  contact@raivanglobal.com within a few minutes (look in Spam too). Press Reply: it should address
  the email you typed.

| It prints        | Meaning                                                                    |
| ---------------- | -------------------------------------------------------------------------- |
| `"unconfigured"` | `ENQUIRY_TO` is missing. Fix `.env.docker`, then `dc up -d nextjs`         |
| `"delivery"`     | Resend refused it. See `dc logs --tail 50 nextjs` and the Resend dashboard |
| `"rate"`         | More than 5 tries in 10 minutes, or 50 enquiries in a day. Wait            |
| `"origin"`       | The `Host` or `Origin` part of the command was mistyped                    |

- **Undo:** nothing to undo.

## Stage 6. Switch it on

Server: `nano .env.docker`, change `WEBSITE_MODE=redirect` to `WEBSITE_MODE=live`, then:

```bash
dc up -d caddy
```

- **Check** (Mac):
  ```bash
  curl -s  https://raivanglobal.com/ | grep -o '<title>[^<]*'       # RAIVAN Global — …
  curl -sI https://www.raivanglobal.com/ | grep -i location         # https://raivanglobal.com/
  curl -sI https://raivanglobal.com/report/x | grep -i location     # https://audit.…/report/x
  curl -s  https://raivanglobal.com/sw.js | head -2                 # "Kill-switch service worker"
  curl -sI https://raivanglobal.com/ | grep -i content-security     # default-src 'none'; …
  curl -s  https://audit.raivanglobal.com/api/health -o /dev/null -w '%{http_code}\n'   # 200
  ```
  Then use the site on your phone and send one **real test enquiry** with the form. It should say
  "Thank you." and the email should arrive.
- **Undo (seconds, works at any time later too):** set `WEBSITE_MODE=redirect` again and run
  `dc up -d caddy`. Everyone goes to the audit address again.

## Stage 7. Turn on automatic updates

Server: `crontab -e`, and add this line at the end:

```
*/5 * * * * cd /home/deploy/app && python3 -I deploy/website_sync.py >> /home/deploy/website.log 2>&1
```

- **Check:** after your colleague's next change (GitHub build about 2 minutes, then up to 5 more),
  `tail -3 ~/website.log` shows `OK: website version …`. It writes nothing when nothing is new.
- **Undo:** `crontab -e` and delete the line. The website stays as it is.

## Stage 8. Remove the old Vercel form

Only after a real enquiry arrived in stage 6. Until then the Vercel preview still needs it.

1. Website repo on github.com → open `api/enquiry.js` → ⋯ → **Delete file** → Commit to `main`.
2. Vercel → the project → Settings → Environment Variables: delete `RESEND_API_KEY`. In Resend,
   revoke that key **if it is not the one our server uses**. Then pause or delete the Vercel
   project, so there is only one website.

- **Check:** the form on raivanglobal.com still works.
- **Undo:** the commit's page on GitHub → Revert.

After a few stable days: `rm ~/app/.env.docker.pre-website`, and delete the `RETIRED_DOMAIN` line.

## Every day

Run these on the server, from `~/app`:

| I want to…                             | Command                                                           |
| -------------------------------------- | ----------------------------------------------------------------- |
| See the versions and which one is used | `python3 -I deploy/website_sync.py list`                          |
| Go back one version                    | `python3 -I deploy/website_sync.py rollback`                      |
| Go back to a certain one               | `python3 -I deploy/website_sync.py rollback <name from the list>` |
| Allow updates again                    | `python3 -I deploy/website_sync.py resume`                        |
| Hide the website completely            | Undo of stage 6                                                   |
| See why an update did not arrive       | `tail -20 ~/website.log`, and the website repo's Actions tab      |

**Going back also pauses updates**, or the bad version would return 5 minutes later. After your
colleague has fixed it, run `resume`.

**What the server refuses:** builds over 100 MB or 2,000 files, links, hidden files (names starting
with a dot), or no `index.html`. The current site stays up, and the log says why every 5 minutes.

**What the website cannot do**, whatever is pushed to it: read a signed-in client's data, use any
audit address except the enquiry form, load scripts or trackers from other sites, or replace old
audit links such as `/auth/…`. If your colleague needs something from another site (a map, a video,
analytics), ask Claude to change the rule in `deploy/Caddyfile`.

**What we cannot prevent:** pushes go live without your approval, so wrong wording or a misleading
page can be public until you go back. Your colleague should use two-factor sign-in on GitHub.

## Payment webhook on the old address

raivanglobal.com still passes Razorpay's payment messages to the audit app, because the live check
that Razorpay uses the new address is not ticked off yet (MASTER.md N29). To finish: Razorpay →
Webhooks shows `https://audit.raivanglobal.com/api/webhooks/razorpay`, and one test payment shows a
successful delivery there. Then ask Claude to remove the `@webhook` block from `deploy/Caddyfile`.
