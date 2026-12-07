# Deploying Pulse to a Hostinger VPS

One origin: the NestJS server serves the API under `/api` and the built Angular app
everywhere else. One process, one domain, no CORS, and the refresh cookie stays
`SameSite=Lax`.

> **Why a VPS and not Hostinger's web hosting.** The shared/premium tiers are built around
> PHP and give you no way to keep a Node process alive. NestJS needs the VPS tier (which is
> what Hostinger's "Node.js hosting" runs on anyway).

## What runs where

```
                  ┌──────────────── VPS ────────────────┐
  browser ──443──▶│ nginx (TLS)  ──▶  node (port 3000)  │
                  │                      │              │
                  │                      ├─ /api/*   → NestJS
                  │                      └─ anything → index.html
                  │                                     │
                  │                   MySQL ◀───────────┘
                  └─────────────────────────────────────┘
```

nginx is optional on day one — Node can listen on 443 directly — but it is the easier place
to terminate TLS and it is what the rest of this runbook assumes.

## The two repositories, and the domain

Pulse is two GitHub repos, and only one of them runs on the VPS.

| Repo | What goes on the box | How |
|---|---|---|
| `Adisabag5/sequencer-server` | The whole repo, cloned | Runs as a process (pm2) or containers (Compose) |
| `Adisabag5/visual-sequencer` | Only `dist/<project>/browser/`, the built static files | Built on your machine or in CI, copied to `CLIENT_DIST`. Angular does not run on the server — there is nothing to keep alive |

Both are public, so the VPS clones over HTTPS with no credentials:

```bash
git clone https://github.com/Adisabag5/sequencer-server.git /home/adi/pulse
```

If either is ever made private, a **read-only deploy key** per repo is the right answer
(`ssh-keygen` on the VPS, paste the public half into Settings → Deploy keys), not your own
SSH key and not a password.

The frontend needs no change for this: `environment.production.ts` already sets
`apiBaseUrl: '/api'`, and `angular.json` swaps it in for the production build. Same origin,
relative path, no CORS.

### Where to build the frontend

**In CI, and it deploys itself.** A merge to `visual-sequencer`'s `main` builds the app and
rsyncs it onto this box — see that repo's own
[`DEPLOY.md`](https://github.com/Adisabag5/visual-sequencer/blob/main/DEPLOY.md). Nothing
here needs doing for a frontend release, and nothing restarts.

By hand, when Actions is down:

```bash
cd ~/DEV/visual-sequencer
pnpm install --frozen-lockfile
pnpm build
rsync -a --exclude index.html dist/beat-it/browser/ root@<vps-ip>:/var/www/pulse/client/
rsync -a --delete            dist/beat-it/browser/ root@<vps-ip>:/var/www/pulse/client/
```

Not on the VPS: `pnpm build` there puts Node, pnpm and a few hundred MB of `node_modules`
on a box that otherwise needs only Docker, and an Angular build can be OOM-killed on the
smallest plans.

Two passes, not one, and `--delete` only on the second. `index.html` names content-hashed
chunks, so copying it first serves a page referencing assets that are not up yet; and
without `--delete` at all, old chunks accumulate forever. The pipeline does the same two
passes for the same reason.

### Pointing the domain at it

The domain lives in hPanel; the VPS is just an IP. Two records, at
**hPanel → Domains → DNS Zone**:

| Type | Name | Value |
|---|---|---|
| `A` | `@` | the VPS's IPv4 |
| `A` | `www` | the same IPv4 (or a `CNAME` to the apex) |

Delete any pre-existing `A` record for `@` first — a new domain usually points at
Hostinger's parking page, and two `A` records mean half your visitors land there. If the
VPS has IPv6, add the matching `AAAA` records or drop its `AAAA` entirely; a stale `AAAA`
is the classic "works on my phone, not on my laptop" bug.

```bash
dig +short your-domain          # should print the VPS IP, and nothing else
```

Certbot needs this to resolve before it can issue a certificate, so do it first and give it
a few minutes.

### Firewall

```bash
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
```

Note what is *not* opened: 3000 and 3306. The app is published to `127.0.0.1` only and
nginx reaches it there. Be aware that Docker publishes ports by writing its own iptables
rules, which bypass `ufw` — so `ports: - '3000:3000'` in Compose would be reachable from
the internet even with the firewall up. That is why the compose file binds to loopback.

## One-time setup

**1. Node and MySQL**

Install Node 24 (`.nvmrc`) and MySQL. Create the database and a user that owns only it:

> **Why 24 and not the newest.** Odd-numbered Node releases never become LTS — they stop
> getting security fixes within months, which is the wrong property for a box you intend to
> leave running. Node 24 is the Krypton LTS line. Node 26 (Lithium) is the newer LTS, so
> this is a deliberate choice of the more settled line rather than the latest one; moving
> up later means changing `.nvmrc` and reinstalling on the VPS.


```sql
CREATE DATABASE pulse CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'pulse'@'localhost' IDENTIFIED BY '<a long random password>';
GRANT ALL PRIVILEGES ON pulse.* TO 'pulse'@'localhost';
FLUSH PRIVILEGES;
```

Do not reuse the dev password, and do not grant anything outside `pulse.*`.

**2. `.env` on the server**

Copy `.env.example` and fill it in. The values that matter in production:

| Key | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Turns `synchronize` **off**, migrations **on**, and `secure` on the cookie. Getting this wrong is the worst single mistake available here. |
| `JWT_SECRET` | `openssl rand -base64 48` | Never the dev value. |
| `JWT_REFRESH_SECRET` | a **different** `openssl rand -base64 48` | A leaked access secret must not mint refresh tokens. |
| `CORS_ORIGIN` | `https://your-domain` | Unused while single-origin, but it is validated at boot, so it must be present and real. |
| `CLIENT_DIST` | `/var/www/pulse/client` | Absolute path to the Angular build. Omit it and the server is API-only. |
| `TRUST_PROXY` | `1` | nginx sits in front, so without it every request looks like it came from nginx and **all visitors share one rate-limit bucket** — a few sign-in attempts would lock out everyone. Omit it if you expose Node directly, or clients can forge `X-Forwarded-For` and dodge the limit. |
| `DB_*` | the database above | |

`validateEnv` fails the boot on a missing or malformed key, so a bad `.env` stops the
server instead of surfacing later as a confusing runtime error.

**3. TLS**

Point the domain at the VPS, then Let's Encrypt via certbot. The refresh cookie is `Secure`
in production, so **without HTTPS nobody can stay signed in** — the browser will refuse to
store it.

## Each deploy

Both halves are automated now — the frontend from
[`visual-sequencer`](https://github.com/Adisabag5/visual-sequencer/blob/main/DEPLOY.md)'s
own workflow, the backend from this repo's (see *Each deploy* under Docker, below). What
follows is the manual equivalent, which is still the fallback:

```bash
# 1. Frontend — built wherever you build, copied to CLIENT_DIST
cd visual-sequencer
pnpm install --frozen-lockfile
pnpm build
rsync -a --exclude index.html dist/beat-it/browser/ user@vps:/var/www/pulse/client/
rsync -a --delete            dist/beat-it/browser/ user@vps:/var/www/pulse/client/

# 2. Backend
cd sequencer-server
git pull
pnpm install --frozen-lockfile
pnpm build
pm2 restart pulse-api        # or: systemctl restart pulse-api
```

Pending migrations run **at boot** in production (`migrationsRun: true`), so the schema can
never be older than the code. To see what will run before restarting:

```bash
pnpm migration:show
```

### Keeping it alive

```bash
pm2 start dist/main.js --name pulse-api
pm2 save && pm2 startup     # survive a reboot
```

`enableShutdownHooks()` is on, so a `SIGTERM` from pm2 or systemd closes the database pool
and finishes in-flight requests instead of cutting them off.

### nginx

```nginx
server {
  listen 443 ssl http2;
  server_name your-domain;

  # certbot fills these in
  ssl_certificate     /etc/letsencrypt/live/your-domain/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/your-domain/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

## Running it with Docker

Everything above assumes Node installed on the VPS, pm2 keeping it alive, and nginx plus
certbot in front. The alternative is `Dockerfile` + `docker-compose.yml` in this repo: one
command brings up **Traefik, the API and MySQL**, and the box needs nothing installed but
Docker. On this path the nginx and certbot sections above do not apply — Traefik is the
reverse proxy and it obtains the certificates itself.

> **Which to pick.** pm2 is fewer moving parts and lets you `pnpm migration:show` on the
> spot. Docker gives you the same image on your laptop and the server, MySQL you never
> installed by hand, TLS without a renewal cron, and restart policies that survive a reboot
> without `pm2 startup`. They are alternatives — running both means two things fighting
> over port 443.

### What the image is

Two stages (`Dockerfile`). The builder installs every dependency and runs `pnpm build`;
the final image gets only `dist/` and the production `node_modules`, runs as the
unprivileged `node` user, and has `NODE_ENV=production` baked in — so the thing that
decides whether TypeORM reshapes your schema is a property of the image, not of a file
somebody might forget to edit.

### What Traefik is doing

Traefik is the reverse proxy, and it replaces three things from the first half of this
file: the nginx server block, certbot, and the renewal timer. It reads its configuration
from **container labels** over the Docker socket, so routing a service means describing it
on the service itself:

```yaml
    labels:
      - 'traefik.enable=true'
      - 'traefik.http.routers.pulse.rule=Host(`${DOMAIN}`)'
      - 'traefik.http.routers.pulse.entrypoints=websecure'
      - 'traefik.http.routers.pulse.tls.certresolver=letsencrypt'
      - 'traefik.http.services.pulse.loadbalancer.server.port=3000'
```

Four things about that setup are deliberate:

- **`exposedbydefault=false`.** A container is routed only if it says `traefik.enable=true`.
  Without it, every container in the project — the database included — would get a route.
- **The HTTP→HTTPS redirect is on the entrypoint**, not on each router. One rule no new
  service can forget.
- **The ACME challenge is TLS-ALPN**, answered on 443, which Traefik already owns. No DNS
  API token and no webroot shared with the app.
- **No dashboard.** It needs `--api.insecure=true`, and a published port is reachable from
  the internet whatever `ufw` says, so it would be a public map of every route on the box.

**`www` gets its own router, which only redirects.** If the DNS has a `www` record — and
Hostinger adds one by default — it needs a router, or visitors typing `www.` get a
*certificate* error rather than a 404. TLS is negotiated before any routing happens, so
with no router asking for a certificate that covers `www`, Traefik falls back to its
self-signed default and the browser refuses before it can be redirected anywhere. A second
router fixes that: Traefik requests a certificate per router, so `www` gets its own
single-name certificate rather than being added to the apex's. Two certificates, two
orders against Let's Encrypt's weekly budget — and the apex's existing one is left
untouched, which is why adding this did not reissue it.

A redirect rather than serving the app on both names, because the session design assumes
one origin: the refresh cookie is set on the apex and `CORS_ORIGIN` lists the apex, so
answering on `www` too would hand a visitor a cookie scoped to the wrong host and fail in
ways that are painful to reproduce. The apex router deliberately carries no middleware, so
nothing sits between a visitor and the site.

The redirect status depends on the method, which is better than it sounds: a `GET` gets
**301** and anything else gets **308**. 301 is the cacheable, SEO-correct answer, but it
also lets a client turn the request into a `GET` — harmless when it already was one, and a
silently dropped body for a `POST`. Traefik avoids that by switching to 308 for every
non-`GET` method, so a `POST` to `www` arrives at the apex as a `POST`. The path and query
survive either way, through the regex capture.

Two Traefik-specific failure modes worth knowing before the first deploy. The
`letsencrypt` volume holds `acme.json`, which holds the certificate private keys: lose it
and every redeploy asks Let's Encrypt for new certificates, which has a weekly limit you
can reach while debugging. And the Docker socket is mounted into Traefik — read-only, but
still root-equivalent on the host, which is the price of label-based discovery.

```bash
docker compose logs -f reverse-proxy   # certificate acquisition shows up here
```

### First run

```bash
# On the VPS, in the repo
cp -n .env.example .env  # -n: refuses to overwrite an existing .env
```

Two Compose-only keys on top of that table:

| Key | Value | Why |
|---|---|---|
| `DB_ROOT_PASSWORD` | `openssl rand -base64 24` | The MySQL container's root password. The app never uses it; the image initialises with it. Compose refuses to start without it. |
| `DOMAIN` | `pulse.example.com` | The host Traefik routes, and the name on the certificate. Bare hostname, no scheme. It must already resolve to this VPS. |
| `ACME_EMAIL` | your mailbox | Where Let's Encrypt sends expiry warnings. |

`DB_USER` must not be `root` — the MySQL image refuses to create a user that already
exists. Use the application user from the SQL at the top of this file.

`DB_HOST`, `DB_PORT`, `NODE_ENV`, `PORT` and `TRUST_PROXY` are set by `docker-compose.yml`
and override whatever `.env` says. `DB_HOST` is `db`, the service name: inside a container
`localhost` is the container itself, which is the most common reason a dockerised app
cannot find its database.

```bash
docker compose pull                     # the app image comes from GHCR
docker compose up -d
docker compose logs -f app              # watch the migrations run
curl -s https://$DOMAIN/api/health      # {"status":"ok","database":"up"}
```

The app image is **pulled, never built here** — see *Each deploy* below. If this is the
very first `pull` on a fresh box and it fails with `denied` or `unauthorized`, the GHCR
package is still private: either make it public (Package settings → Change visibility,
which is consistent with the repository being public) or log in on the box with a token
that has only `read:packages`:

```bash
echo "$GHCR_READ_TOKEN" | docker login ghcr.io -u adisabag5 --password-stdin
```

Nothing but Traefik publishes a port, so there is no `localhost:3000` to curl any more.
To reach the app without going through DNS and TLS at all:

```bash
docker compose exec app node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(console.log)"
```

The database lives in a named volume (`db-data`), so `docker compose down` keeps it and
only `docker compose down -v` destroys it. MySQL is **not** published to the host at all —
the app reaches it over the Compose network.

### Each deploy

**Nothing to run.** A merge to `main` deploys itself, once you approve it:

```
merge to main  →  CI (check)  →  build + push to GHCR  →  [your approval]  →  VPS pulls
                                                                           →  /api/health polled
```

`.github/workflows/deploy.yml` does it. Three properties of that shape are the point:

- **The image is built once, in CI, and the box pulls it by digest.** A 1 vCPU VPS
  compiling TypeScript competes with the server it is about to replace. The digest, not the
  `prod` tag, is what the box is told to run: a tag is a mutable pointer and can move
  between your approval and the pull — two deploys approved out of order is enough — and
  the box would then start an image nobody approved while the run reported the commit it
  meant to ship. After `up -d` the job inspects the running container and fails if its
  repository digest is not the one it asked for.
- **It will not roll production backwards.** `workflow_run` fires whenever a CI run
  finishes, and runs finish out of order, so a slow run on an older commit can land after a
  newer one is already live. The box records what is deployed in
  `$DEPLOY_PATH/.deployed-revision`, and a candidate that is an ancestor of that fails the
  deploy — decided on the box, holding the deploy lock, because anywhere else the answer is
  already stale by the time it is used. The same lock (`$DEPLOY_PATH/.deploy.lock`, via
  `flock`) keeps a deploy you run by hand from interleaving with this one.
- **It waits for you.** The `deploy` job targets the `production` GitHub Environment, which
  has a required reviewer, so nothing touches the box until you click. That gate is not
  ceremony: `migrationsRun: true` means every deploy is an unattended schema change.
- **A green deploy means a server that answers.** The last step polls
  `https://$DOMAIN/api/health` for two minutes and fails the job if it never returns
  `"status":"ok"`.

What happens on the box, in the one SSH command the job runs:

```bash
cd "$DEPLOY_PATH"
flock .deploy.lock                       # or wait for whoever holds it
git fetch origin main
# refuse if $SHA is an ancestor of $(cat .deployed-revision)
git checkout main && git reset --hard "$SHA"
echo "APP_IMAGE=$IMAGE@$DIGEST" >> .env  # replacing any previous line
docker compose pull
docker compose up -d
# fail unless the running container's repo digest is $IMAGE@$DIGEST
echo "$SHA" > .deployed-revision
docker image prune -f
```

`APP_IMAGE` is written into `.env` rather than passed to that one command on purpose:
otherwise the next `docker compose up -d` run by hand on the box falls back to
`${APP_IMAGE:-…:prod}` and can quietly move the app off the approved image — which is the
whole thing a pinned rollback has just gone to the trouble of avoiding.

Pulse's client deploys from its own repository on the same principle, and the two never
wait for each other: `Adisabag5/visual-sequencer`'s workflow rsyncs the built app into the
bind mount, with no gate and no restart, because there is no schema change in a frontend
release. Its [`DEPLOY.md`](https://github.com/Adisabag5/visual-sequencer/blob/main/DEPLOY.md)
is the other half of this runbook.

The `git reset --hard` is there because the compose file, the Traefik labels and the
migrations all live in the repo: the checkout has to match the image being started, or a
deploy can run a new image against last week's compose configuration. It leaves untracked
and ignored files alone, so `.env` survives it.

Compose starts the new container and stops the old one — a gap of a few seconds, which is
the honest cost of one instance. Pending migrations run at boot, so there is no separate
migration step, and Traefik picks up the replacement container by itself.

#### What has to exist in GitHub

One Environment named **production** (Settings → Environments), with **Required
reviewers** ticked and yourself added — without that the deploy is not gated and runs
straight through. On that environment:

| | Kind | Value |
|---|---|---|
| `DEPLOY_HOST` | secret | the VPS, hostname or IP |
| `DEPLOY_USER` | secret | the deploy user, not root |
| `DEPLOY_PATH` | secret | where this repo is cloned on the box — `/home/adi/pulse` on the current VPS, which is what `docker compose ls` reports as the project's config path |
| `DEPLOY_SSH_KEY` | secret | the **private** half of a keypair whose public half is in that user's `authorized_keys`. Its own key, not yours — this one is revocable without locking you out |
| `DEPLOY_SSH_KNOWN_HOSTS` | secret | `ssh-keyscan -H <host>` run from a machine you trust, pasted whole |
| `DEPLOY_DOMAIN` | **variable** | `pulse.example.com`, for the health poll. A variable, not a secret: it is on every certificate the site serves |

Environment secrets rather than repository secrets, so nothing else in this repo can reach
the box. `DEPLOY_SSH_KNOWN_HOSTS` exists instead of `StrictHostKeyChecking=no`: without a
pinned host key the runner accepts whatever answers on port 22, which is the one thing an
SSH deploy ought to be certain about.

Check it rather than assume it, because each half fails silently in its own way. A missing
secret is not reported as a missing secret: the value expands to nothing, `ssh` is left
without a destination, and the job dies with its usage text and exit 255. A missing
reviewer rule is quieter still — the deploy just runs, unattended, which is the one thing
the gate exists to prevent.

```bash
gh secret list --env production
gh variable list --env production
gh api repos/Adisabag5/sequencer-server/environments/production \
  --jq '[.protection_rules[] | select(.type=="required_reviewers") | .reviewers[].reviewer.login]'
```

Five names from the first, one from the second, and your own login from the third.

Ask for the `required_reviewers` rule **by name**, rather than checking that
`protection_rules` is non-empty. A wait timer is a protection rule too, and so is a branch
rule, so a non-empty array is just as consistent with a deploy that pauses for a minute
and then proceeds with nobody having approved anything. `[]` from that query means the
gate is missing however many rules the environment has.

Adding the reviewer is best done in the UI — Settings → Environments → production →
**Required reviewers** — because it edits that one control and leaves everything else
alone. The API can do it, but `PUT /environments/{name}` **replaces the whole
environment**: every field absent from the body is cleared, so the obvious one-liner
silently drops an existing wait timer and any environment-level branch restriction. Read
both back and pass them through:

```bash
env=$(gh api repos/Adisabag5/sequencer-server/environments/production)
gh api --method PUT repos/Adisabag5/sequencer-server/environments/production --input - <<JSON
{"wait_timer": $(printf '%s' "$env" | jq '[.protection_rules[] | select(.type=="wait_timer") | .wait_timer] | first // 0'),
 "prevent_self_review": false,
 "reviewers": [{"type":"User","id":$(gh api user --jq .id)}],
 "deployment_branch_policy": $(printf '%s' "$env" | jq -c '.deployment_branch_policy')}
JSON
```

`prevent_self_review` has to be `false` here: you are both the only reviewer and the only
author, so preventing it would gate every deploy on a person who does not exist.

That key is the real cost of this shape, and it does not go away by building elsewhere:
GitHub holds something that can reach the box. Scope it as far down as it will go — its
own unprivileged user, a key used for nothing else, and `docker` group membership rather
than passwordless sudo.

#### Rolling back

The previous image is still in the registry under its own SHA tag — that is what the SHA
tag is for, since `prod` moves with every deploy. On the box, edit the `APP_IMAGE` line in
`.env` and bring it up:

```bash
cd "$DEPLOY_PATH"
# The SHA tag is easier to read; a @sha256:… digest is exact. Either works here.
sed -i '/^APP_IMAGE=/d' .env
echo 'APP_IMAGE=ghcr.io/adisabag5/sequencer-server:<previous-sha>' >> .env
docker compose pull app && docker compose up -d
curl -s https://$DOMAIN/api/health
```

In `.env` rather than `APP_IMAGE=… docker compose up -d`, so the pin survives the next
restart — a one-command override is gone the moment anyone runs plain `up -d`.

Compose substitutes `${APP_IMAGE:-…:prod}`, so this pins that one image and nothing else
changes. Find the SHA in the deploy run, or the digest in the repo's Packages tab.

Leave `.deployed-revision` alone while you do this. It records the newer commit, which is
correct — that commit *has* been deployed — and it means the fix you push next, being a
descendant, deploys normally. If you instead need the pipeline to put an **older** commit
live deliberately, write that commit into the file (or delete it) before approving, or the
deploy will refuse to go backwards.

Two things it does **not** undo, and both matter more than the image:

- **Migrations.** They ran at boot and they do not reverse themselves. An older image
  against a newer schema is usually fine (TypeORM does not check) but is not guaranteed,
  and a migration that dropped a column has taken the data with it. For a bad migration
  the honest path is `pnpm migration:revert` against the database, then roll the image
  back.
- **The client.** It is a bind mount from the host written by the other repository's
  deploy, so rolling the server back leaves the frontend where it was.

To make the rollback the new normal rather than a pin, revert the commit on `main` and let
the pipeline deploy it. Deploying is the only path that moves the `prod` tag.

#### Doing it by hand

Still works, and it is the fallback when GitHub Actions is down or the gate is in the way:

```bash
# On the VPS
cd "$DEPLOY_PATH"
git pull
docker compose pull && docker compose up -d
```

That pulls whatever `APP_IMAGE` in `.env` points at — the digest the last deploy pinned,
or `prod` if there is no such line, and neither is necessarily what `git pull` just
brought. It also leaves `.deployed-revision` stale, so update it if you want the next
pipeline deploy to compare against reality. To run a local build instead, add
`build: .` back to the app service; a 1 GB box may be OOM-killed compiling it.

### Backing up the database

The `db-data` volume is the only thing on this box that cannot be rebuilt from git.
`ops/backup-db.sh` dumps it through the running container, gzips it, verifies the dump
and rotates the old ones. It runs on the **host**, not inside a container.

Run it once by hand before trusting it to cron:

```bash
BACKUP_DIR=~/backups/pulse ops/backup-db.sh
```

It prints the file it wrote and its size, then lists anything it deleted. A fresh database
dumps to a handful of KB; if it comes out at a few hundred bytes, the dump is empty and
something is wrong with the credentials rather than with the script.

Then schedule it as `adi` — no `sudo`, because the account is already in the `docker`
group, and because files under your own home are trivial to copy off the box later:

```bash
crontab -e
```

```cron
30 3 * * * BACKUP_DIR=/home/adi/backups/pulse /home/adi/pulse/ops/backup-db.sh >> /home/adi/backups/pulse.log 2>&1
```

Four things about that line, each of which is a way cron jobs silently never run:

- **Absolute paths, always.** cron starts in `$HOME` with a near-empty `PATH`
  (`/usr/bin:/bin`), and none of your shell profile is loaded. `docker` is in `/usr/bin`
  so it resolves, but the script itself will not if you write `ops/backup-db.sh`.
- **Redirect the output.** Without `>>`, cron mails it to the local user, and on a VPS
  with no mail transport configured that output is simply discarded — including the error
  that tells you why the backup failed.
- **The schedule is in the server's timezone**, not yours. `timedatectl` says which; a
  fresh VPS is usually UTC. 03:30 is deliberately not 03:00 — every other cron job on
  every other box also runs at 03:00.
- **`-T` is why this works at all.** cron has no TTY, and `docker compose exec` without
  `-T` tries to allocate one and fails. It is already in the script; don't remove it.

Check it after the first night:

```bash
ls -lh ~/backups/pulse/
tail ~/backups/pulse.log
```

**Then get a copy off the box.** A backup that lives on the same disk as the database
survives a bad migration or a dropped table, and nothing else — not a failed disk, not a
deleted VPS, not a compromised host. From your Mac:

```bash
rsync -avz --delete adi@72.61.84.20:backups/pulse/ ~/backups/pulse/
```

Those dumps contain bcrypt password hashes and refresh-token hashes, which is why the
script writes them `0600` in a `0700` directory. Treat the local copies the same way.

**Restoring** is in the comment header of `ops/backup-db.sh`, including how to practise it
against a scratch database. Do that once while nothing is at stake — an untested restore
is a hope, not a backup.

### Serving the frontend from the container

This is wired up already: the app service mounts `/var/www/pulse/client` read-only at
`/srv/client` and sets `CLIENT_DIST: /srv/client`. Two things about that are worth
understanding before the first deploy.

**`CLIENT_DIST` is set in compose, not in `.env`.** The value is a path *inside* the
container. Put a host path like `/var/www/pulse/client` in `.env` and the container cannot
see it, so the server refuses to boot — which is the right failure, but a confusing one if
you do not know why.

**The host directory must exist, with an `index.html` in it, before `up`.** Docker creates
a missing bind-mount source as an empty directory rather than failing, and the server then
refuses to boot for want of an `index.html`. So the client is copied up *first*:

```bash
ssh you@vps 'sudo mkdir -p /var/www/pulse/client && sudo chown -R $USER /var/www/pulse/client'
```

Then let `visual-sequencer`'s deploy workflow fill it — a merge to its `main` is all it
takes, and its [`DEPLOY.md`](https://github.com/Adisabag5/visual-sequencer/blob/main/DEPLOY.md)
documents that flow. By hand, from that repo on your machine:

```bash
pnpm build
rsync -a --exclude index.html dist/beat-it/browser/ you@vps:/var/www/pulse/client/
rsync -a --delete            dist/beat-it/browser/ you@vps:/var/www/pulse/client/
```

`--delete` matters: Angular hashes filenames (`main-J2H5NPNG.js`), so without it every
deploy leaves the previous build's chunks behind and the directory grows forever. The
two-pass split matters for the other direction — `index.html` must not go up before the
chunks it names.

**Order, on a brand-new box:** the client has to be there before the server's first `up`,
or the server refuses to boot for want of an `index.html`. That is the right failure, but
it means the first client deploy comes first.

A bind mount rather than baking the client into the server image, because the two
repositories release on their own schedules — a frontend fix should not need a server
rebuild, and `rsync` of 740 KB is faster than any image build. The trade is that the
client is now state on the host that no `git pull` restores; it comes from the build above.

Then the whole site is one router and one certificate: `/api/*` is the API, everything else
is the Angular app with its deep-link fallback. Same origin, so no CORS and the refresh
cookie stays `SameSite=Lax`. Worth knowing which way the fallback leans: an unknown path
under `/api` is still a JSON 404, while any other unknown path returns `index.html` so the
Angular router can decide — otherwise a deep link like `/auth` would 404 on reload.

### With Dokploy

Dokploy is a PaaS you host yourself — it owns Traefik, Let's Encrypt and the Docker
daemon on the VPS. That replaces three sections of this runbook: no nginx server block, no
certbot, no pm2, and no `.env` file edited over SSH. What stays is the `Dockerfile`.

**Create it as an Application with build type `Dockerfile`, plus a managed MySQL
service** — not a Compose service, and not a Template (those are one-click recipes for
existing open-source projects, not a way to deploy your own repo).

Nixpacks is Dokploy's default build type and is the wrong choice here: it would run
`pnpm start` — `nest start`, which wants the Nest CLI at runtime — and nothing would set
`NODE_ENV=production`, which is what keeps TypeORM's `synchronize` away from a real
schema. The image in this repo settles both by construction. Dokploy's own docs also warn
that Nixpacks and Heroku builds "can lead to timeout on your server or even freezing your
server", which is the OOM note above in different words.

| Dokploy field | Value |
|---|---|
| Build Type | `Dockerfile` |
| Dockerfile Path | `Dockerfile` |
| Docker Context Path | *(blank — the repo root)* |
| Docker Build Stage | *(blank; the last stage, `runner`, is the one wanted)* |
| Domains → Container Port | `3000` |
| Domains → HTTPS + Certificate | on, `letsencrypt` |

The **Environment** tab is the `.env`: the same keys as the table above, with two
differences. `DB_HOST` is the **Internal Host** value shown on the MySQL service's
*Connection* tab (Dokploy's hostname, not `db` and not `localhost`), and `TRUST_PROXY=1`
because Traefik is the one proxy hop in front. `NODE_ENV` and `PORT` are already baked
into the image, so they are optional there.

Scheduled backups to S3 are a tab on the managed database, which is most of the argument
for using it instead of running MySQL yourself in a Compose service.

**If you do choose the Compose type**, `docker-compose.yml` here needs three edits, because
it was written for plain Docker on a VPS:

1. Add `dokploy-network` to **both** services. Dokploy attaches it only to the service you
   point the domain at, and the app then cannot reach the database.
2. Drop the `reverse-proxy` service and the app's `traefik.*` labels. Dokploy runs its own
   Traefik and writes its own labels; two of them on one box fight over 80 and 443.
3. Bind mounts must be relative, like `../files/client`. Dokploy says absolute host paths
   "will be cleaned up during deployments" — exactly what the commented-out
   `/var/www/pulse/client` mount is.

The UI's environment variables are written to a `.env` next to the compose file rather than
injected into containers, which this file already expects (`env_file: .env`), so that part
needs no change.

**The frontend** becomes a second Dokploy Application from the `visual-sequencer` repo with
build type `Static` (its domain wants container port **80**). Give it the apex host with
path `/`, and give the API the *same* host with path `/api` and **Strip Path off** — every
server route lives under that prefix. Same host means the single-origin reasoning this
whole file rests on still holds: no CORS, and the refresh cookie stays `SameSite=Lax`.
`CLIENT_DIST` then goes unset, because Nest is no longer the thing serving the client.

Dokploy's docs recommend building in CI and deploying a prebuilt image (Source Type
`Docker`) rather than building on the VPS. That is the upgrade path once the build starts
straining the box: GitHub Actions builds this same `Dockerfile`, pushes to GHCR, and
Dokploy pulls it.

### Without Compose

The image is useful on its own, against a MySQL you already run:

```bash
docker build -t sequencer-server .
docker run -d --name pulse-api --restart unless-stopped \
  --env-file .env -e NODE_ENV=production -e TRUST_PROXY=1 \
  -p 127.0.0.1:3000:3000 sequencer-server
```

`DB_HOST` then has to be something the container can reach — `host.docker.internal` on
Docker Desktop, or the host's bridge IP on Linux. `localhost` will not work.

### Docker-specific things that will bite

- **Publishing a port "just to test".** Docker writes its own iptables rules, so
  `ports: - '3000:3000'` is reachable from the internet even when `ufw` says that port is
  closed — the API served without TLS, right next to the Traefik that has it. Only Traefik
  publishes anything in this compose file. To poke at the app, `docker compose exec` into
  it or bind to `127.0.0.1` explicitly.
- **A certificate that will not issue.** Almost always DNS: `DOMAIN` must resolve to this
  VPS *before* Traefik asks, or the TLS-ALPN challenge fails. `docker compose logs
  reverse-proxy` says which. Debug against the staging CA (the commented line in the
  compose file) so a few failed attempts do not spend the weekly budget on the real one.
- **`docker compose down -v`.** The `-v` drops the volume, and the database with it.
- **Admins.** `pnpm set-role` needs ts-node, which the production image does not have. Run
  it inside the running container with the compiled code, or against the database directly:
  `docker compose exec db mysql -u root -p -e "UPDATE pulse.users SET role='ADMIN' WHERE email='you@example.com';"`
- **Building on your laptop and pushing the image.** An Apple Silicon Mac builds `arm64`;
  most VPS plans are `amd64`, and the container then refuses to start ("exec format
  error"). CI's runner is `amd64`, so the deploy pipeline never hits this — only a
  hand-built push does. Pass `--platform linux/amd64` if you ever do one.
- **A 1 GB VPS.** Compiling TypeScript on the server can be OOM-killed on the smallest
  plans. This is why the image is built in CI and only pulled here.
- **A changed `DB_NAME` or `DB_USER` after first boot.** The MySQL image only creates them
  on an empty volume; on an existing one it ignores those variables and the app fails to
  connect to a database nobody created.

## Checking it worked

```bash
curl https://your-domain/api/health      # {"status":"ok","database":"up"}
# eleventh sign-in attempt in a minute should be 429, not 401
for i in $(seq 1 11); do curl -s -o /dev/null -w "%{http_code} " -X POST \
  https://your-domain/api/auth/signin -H 'Content-Type: application/json' \
  --data '{"email":"nobody@example.invalid","password":"wrong"}'; done; echo
curl -I https://your-domain/             # 200, text/html
curl -I https://your-domain/auth         # 200 — deep links reach the router
```

Then sign in through the UI and reload the page. If the session survives the reload, the
refresh cookie is being set and returned correctly, which exercises TLS, the cookie flags
and the `/api/auth` path in one go.

## First admin

Roles are not settable through the API — signup is public, so a settable role would let
anyone mint an admin. Promote out of band, on the server.

On the **pm2** path, where the repo and its dev dependencies are both present:

```bash
pnpm set-role you@example.com ADMIN
```

On the **Docker** path, call the compiled script directly. The runner image carries
production dependencies only, so there is no pnpm in it to run the package script, and
`pnpm set-role` fails with `command not found`:

```bash
docker compose exec app node dist/scripts/set-role.js you@example.com ADMIN
```

It runs inside the app container, so it reuses that container's validated config and
database connection — no `.env` to pass and no host MySQL client needed. Sign up through
the API first; the script promotes an account that already exists.

## Things that will bite

- **`NODE_ENV` not `production`.** `synchronize` comes back on and TypeORM will reshape the
  schema to match the entities, dropping columns and their data. Check it first, every time.
- **No HTTPS.** The cookie is `Secure`; sessions silently never persist.
- **`CLIENT_DIST` pointing at `dist/pulse` instead of its `browser/`
  subdirectory.** Angular puts `index.html` one level down. The server refuses to boot
  rather than serve nothing, so you will see this immediately.
- **A stale `dist/`.** `pnpm build` before restarting; pm2 runs the compiled output, not
  the sources.
- **`TRUST_PROXY` unset behind nginx.** Sign-in is limited to 10 attempts a minute *per IP*,
  and without this every visitor counts as the same IP. The symptom is users getting 429s
  they did nothing to deserve.
- **Rate-limit counts are per process and in memory.** Restarting clears them, and a second
  instance would double the real limit. Fine for one VPS; not fine the day you scale out.
