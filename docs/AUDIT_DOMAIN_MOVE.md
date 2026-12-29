# Moving the audit site to audit.raivanglobal.com

Steps you do by hand, **in this order**, after the pull request is merged. Do steps 4 to 9 in one
sitting (about 30 to 45 minutes). The server is `189.72.181.45`.

On the server, run commands from `~/app`, with this shorthand (set it in each new session):

```bash
alias dc='docker compose --env-file .env.docker -f docker-compose.yml -f docker-compose.prod.yml'
```

**What visitors will notice:** they have to sign in again (sign-in cookies do not move between
addresses), anyone who installed the app on a phone must reinstall it, and ticks on the report
checklist are not carried over (they are stored in the browser for the old address).

## Before the deploy (safe: the live site does not change)

### 1. Hostinger: add the DNS record

hPanel → Domains → raivanglobal.com → DNS records. First take a screenshot of the whole page.
Add: type **A**, name **audit**, points to **189.72.181.45**, TTL default. Change nothing else.

- **Check** (on your Mac): `dig +short audit.raivanglobal.com` prints `189.72.181.45`. It can take
  up to an hour. Do not go on until it does, or the HTTPS certificate cannot be issued.
- **Undo:** delete that one record.

### 2. Google sign-in: add the new address

Google Cloud Console → APIs & Services → Credentials → your OAuth client. **Add** (keep the old one):

- Authorised redirect URI: `https://audit.raivanglobal.com/api/auth/callback/google`
- Authorised JavaScript origin (if the list is used): `https://audit.raivanglobal.com`

- **Check:** both old and new addresses are listed, and Save succeeded.
- **Undo:** remove the new entries.

Microsoft Entra is not set up yet. When it is, use
`https://audit.raivanglobal.com/api/auth/callback/microsoft-entra-id`.

### 3. Turnstile: add the hostname

Cloudflare dashboard → Turnstile → your widget → add hostname `audit.raivanglobal.com`.
Keep `raivanglobal.com` for now. The keys do not change.

- **Check:** both hostnames are listed.
- **Undo:** remove the new hostname.

### 4. Razorpay: add the website

Razorpay dashboard → Account & Settings → website details: add `https://audit.raivanglobal.com`
(Razorpay may review it before allowing live payments there). **Do not change the webhook yet**;
that is step 9.

- **Check:** the address is listed (or "under review").
- **Undo:** remove it.

### 5. Server: edit `.env.docker`

```bash
ssh deploy@189.72.181.45
cd ~/app && cp -p .env.docker .env.docker.pre-move && nano .env.docker
```

Set these three lines (`RETIRED_DOMAIN` is new; add it under the others):

```
SITE_DOMAIN=audit.raivanglobal.com
NEXTAUTH_URL=https://audit.raivanglobal.com
RETIRED_DOMAIN=raivanglobal.com
```

Do **not** run any `dc up` before step 7: the old code with these values would take
raivanglobal.com offline.

- **Check:** `grep -E '^(SITE_DOMAIN|NEXTAUTH_URL|RETIRED_DOMAIN)=' .env.docker` shows exactly
  those three lines.
- **Undo:** `cp -p .env.docker.pre-move .env.docker`

## Deploy

### 6. Back up first

On the server: `./deploy/backup.sh`, then `cat .shipped-rev` and **write that value down** (it is
the version live now, needed to undo step 7).

- **Check:** the output has a line starting with the date and `OK:`, with no `ERROR` or `WARNING`.
- **Undo:** nothing to undo.

### 7. Deploy

On your Mac, in the repo:

```bash
git switch main && git pull
deploy/ship.sh deploy@189.72.181.45 --dry-run   # read the list of files it would delete
deploy/ship.sh deploy@189.72.181.45
```

Then on the server (no database migration in this change):

```bash
cd ~/app
dc up -d --build
dc up -d --force-recreate caddy    # makes Caddy read the new Caddyfile
dc logs -f caddy                   # wait for "certificate obtained successfully", then Ctrl+C
```

- **Check:** `dc ps` shows every service running or healthy. Then do step 8.
- **Undo** (puts the old address back):
  ```bash
  # Mac
  git switch --detach <value from step 6> && deploy/ship.sh deploy@189.72.181.45 && git switch main
  # server
  cp -p .env.docker.pre-move .env.docker && dc up -d --build && dc up -d --force-recreate caddy
  ```

### 8. Check the addresses (on your Mac)

```bash
curl -s  https://audit.raivanglobal.com/api/health -o /dev/null -w '%{http_code}\n'   # 200
curl -sI 'https://raivanglobal.com/pricing?a=1'       # 307, location: https://audit.…/pricing?a=1
curl -sI  https://www.raivanglobal.com/               # 307, location: https://audit.…/
curl -sI  https://raivanglobal.com/sw.js              # 200, not a redirect
curl -s   https://audit.raivanglobal.com/.well-known/security.txt   # Canonical: …audit…
```

The redirect replies must also show `clear-site-data: "storage"`. Then open `raivanglobal.com` in a
browser you have used with the site before: you should land on the audit address.

- **Undo:** use the step 7 undo.

## After the deploy

### 9. Razorpay: move the webhook

Razorpay dashboard (the mode you use now, Test) → Webhooks → edit the existing one. Change only the
URL to `https://audit.raivanglobal.com/api/webhooks/razorpay`. Keep the same secret and events.
Until you do this, the old address still delivers webhooks to the app.

- **Check:** step 11, "test payment".
- **Undo:** set the URL back to `https://raivanglobal.com/api/webhooks/razorpay`.

### 10. Uptime monitor (Better Stack)

Edit the existing monitor's URL to `https://audit.raivanglobal.com/api/health`. The job heartbeats
do not change.

- **Check:** the monitor shows **Up** within 5 minutes.
- **Undo:** set the old URL back.

Also in Google Cloud Console → OAuth consent screen (Branding), point the home page, privacy and
terms links at the audit address.

### 11. Live checks

| Check        | Do this                                        | Good result                                                                                                                     |
| ------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in      | Sign in with Google, then as admin             | You stay signed in; admin pages show data                                                                                       |
| Questions    | Start a self-check and answer one question     | The "are you human" box works and the next question appears                                                                     |
| Report       | Finish a test audit (this uses Gemini credit)  | The report is ready and the PDF downloads                                                                                       |
| Test payment | Unlock that report with a Razorpay test card   | Report unlocks; Razorpay → Webhooks shows a successful delivery                                                                 |
| Email        | Wait for the "report ready" email for that run | From `noreply@raivanglobal.com`; link starts `https://audit.raivanglobal.com/`; not in spam. Reply address `support@` unchanged |

- **Undo:** if a check fails, use the step 7 undo, then undo steps 9 and 10.

When everything has passed for a few days: `rm ~/app/.env.docker.pre-move` on the server.

## Later: when your colleague's site takes over raivanglobal.com

Do this only after step 9 is done and the checks passed.

1. **Keep control of DNS.** Do not share your Hostinger login. Make the change yourself: only the
   records for `@` and `www`. **Never change the nameservers**, and leave `audit`, the email records
   (MX, SPF, DKIM, DMARC) and the Resend records alone, or email and the audit site break.
2. **Ask your colleague to serve [`deploy/retired-domain/sw.js`](../deploy/retired-domain/sw.js)
   at `https://raivanglobal.com/sw.js`** for at least six months. It removes the old app from
   browsers that did not visit while the redirect was on. Without it they may see old files.
3. Their site must use HTTPS, on every `raivanglobal.com` subdomain: returning browsers have been
   told to insist on it for two years. Also look up `raivanglobal.com` on hstspreload.org.
4. Old links such as `raivanglobal.com/report/…` stop redirecting unless their site redirects them.
   The RAIVAN curriculum guide says courses are reached at raivanglobal.com; update it if needed.
5. Then ask Claude for a small change that removes the `RETIRED_DOMAIN` block from
   `deploy/Caddyfile`, the compose file and `.env.docker`, and remove the old Google, Turnstile and
   Razorpay entries.
