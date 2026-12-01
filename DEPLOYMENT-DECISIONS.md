# Deployment decisions

How `sequencer-server` and Pulse came to run on a VPS, and **why each choice was made**
rather than one of the alternatives.

**This file explains. [DEPLOY.md](DEPLOY.md) instructs.** When you need to *do* something —
deploy, restore a backup, rotate a certificate — go to DEPLOY.md. Come here when you want
to know why it works that way, or when you are about to change it and need to know what
the current shape is protecting you from.

Everything below was verified against the live system on **2026-12-01**, not written from
memory. Where a decision turned out to rest on a wrong assumption, the correction is
recorded rather than quietly fixed — the wrong turn is usually the useful part.

---

## Contents

1. [What is running right now](#1-what-is-running-right-now)
2. [The shape of it, and why](#2-the-shape-of-it-and-why)
3. [Decisions, area by area](#3-decisions-area-by-area)
4. [Tools: what was picked and what was rejected](#4-tools-what-was-picked-and-what-was-rejected)
5. [What went wrong, and what it taught](#5-what-went-wrong-and-what-it-taught)
6. [The commands, and where each one is typed](#6-the-commands-and-where-each-one-is-typed)
7. [Still open](#7-still-open)
8. [Timeline](#8-timeline)
9. [Notes for a future documentation tool](#9-notes-for-a-future-documentation-tool)

---

## 1. What is running right now

| | |
|---|---|
| Host | Hostinger VPS, KVM 2 — 2 vCPU, 8 GB RAM, 100 GB NVMe |
| OS | Ubuntu 24.04.5 LTS |
| Docker | 29.10.0 |
| Domain | `sequencer-server.cloud`, with `www` redirecting to it |
| Certificate | Let's Encrypt, issuer `YR1`, valid to 2027-02-23 |
| Containers | `traefik:v3.8`, `pulse-app` (built on the box), `mysql:8.4` |
| Uptime | the stack has been up continuously since 2026-11-26 10:14 UTC |
| Server timezone | **UTC** — cron times below are UTC, not Israel time |
| Open ports | 22, 80, 443. Nothing else |
| SSH | key-only; root login refused; passwords refused |

Verified responses:

```
GET  /                       200  text/html   <title>Pulse</title>
GET  /api/health             200  {"status":"ok","database":"up"}
GET  /api/beats              401  (guard working)
GET  /api/nope               404  JSON, not the HTML fallback
GET  https://www…/           301  → apex
GET  http://…/api/health     301  → https
Host: nope.example.com       404  (no router matches)
```

Data as of writing: 1 user (ADMIN), 1 profile, 0 collections, 0 beats.

---

## 2. The shape of it, and why

```
                        the internet
                             │
                      :80 ───┴─── :443          ← the only published ports
                             │
                   ┌─────────▼─────────┐
                   │   Traefik v3.8    │  terminates TLS, redirects :80→:443,
                   │  (reverse-proxy)  │  gets certificates from Let's Encrypt
                   └─────────┬─────────┘
                             │  private compose network
                   ┌─────────▼─────────┐
                   │   Nest app :3000  │  /api/*  → the API
                   │   (pulse-app)     │  /*      → the Angular client
                   └────┬─────────┬────┘
                        │         │
         /srv/client ───┘         └─── db:3306
         (read-only bind mount)         │
                                ┌───────▼───────┐
         /var/www/pulse/client   │  MySQL 8.4    │
         on the host             │  volume:      │
                                 │  db-data      │
                                 └───────────────┘
```

Three properties of that picture were chosen deliberately.

**Only Traefik publishes a port.** The app and the database are reachable on the private
Compose network and nowhere else. This is not just tidiness: Docker writes its own iptables
rules which are consulted *before* `ufw`'s, so a published port is reachable from the
internet whatever the firewall says. People discover this by publishing 3306 "behind the
firewall" and finding their database on the public internet. The protection here is that
there is nothing published to expose.

**One origin serves both the API and the client.** `/api/*` is the server, everything else
is the Angular app. That means no CORS to configure, the refresh cookie stays
`SameSite=Lax`, there is one certificate, and one Traefik router. The cost is that the
frontend cannot be moved to its own domain without revisiting the cookie policy
(`SameSite=None`, which requires `Secure`) and `CORS_ORIGIN`.

**One app replica, on purpose.** Traefik would happily load-balance several. The app is not
ready for it: `migrationsRun` applies pending migrations at boot, so N containers would
race on one database with no lock, and rate limiting counts in memory, so the 10-per-minute
sign-in budget would silently become N × 10. Scaling out means a one-shot migration step
and Redis-backed throttling first.

---

## 3. Decisions, area by area

Each entry says what was chosen, why, what was rejected, and — most usefully — **how it
fails** if someone changes it without knowing.

### 3.1 A VPS, not a platform

**Chosen:** a single Hostinger VPS, provisioned by hand.

**Why:** the whole point is learning what a deployment consists of. Render, Railway and Fly
would each have taken this live in an afternoon by hiding exactly the parts worth
understanding — TLS, reverse proxying, process supervision, database lifecycle, backups.

**Rejected:** a managed Postgres/MySQL alongside a PaaS app. Cleaner in production terms,
and the right answer for something with users to lose, but it removes the database
operations entirely.

**How it bites:** everything is yours now. Nothing patches, renews, backs up or monitors
itself unless it is written down below.

### 3.2 Docker Compose, not pm2 behind nginx

**Chosen:** `docker-compose.yml` describing all three services.

**Why:** one file is the whole system — the app, the database, the proxy, and the wiring
between them. Rebuilding the box is `git clone` plus `docker compose up -d`, not a
remembered sequence of `apt install`.

**Rejected:** pm2 + nginx + certbot, which DEPLOY.md still documents as the alternative
path. It is fewer moving parts and a smaller mental model, but the database setup, the
Node version and the nginx config all live in the machine's history rather than in the
repository.

**How it bites:** `docker compose down -v` destroys the database volume. `down` alone is
safe. That one flag is the most dangerous thing in the project.

### 3.3 A two-stage image, running as a non-root user

**Chosen:** `node:24-bookworm-slim`, builder stage installs everything and runs `pnpm
build`, runner stage copies `dist/` and production dependencies only, then `USER node`.

**Why:** the production image carries no TypeScript compiler, no test framework and no dev
dependencies — less to exploit, faster to pull, and the image cannot accidentally depend on
a dev tool at runtime.

**Rejected:** a single-stage image. Simpler Dockerfile, roughly triple the size, and it
ships a build toolchain to production.

**How it bites, and did:** there is no `pnpm` and no `ts-node` in the runner. DEPLOY.md
originally told you to promote the first admin with `pnpm set-role`, which cannot work
there. The correct form is `node dist/scripts/set-role.js`, and that bug lived in the docs
until it was tested.

The `HEALTHCHECK` uses Node's global `fetch` rather than `curl`, because the slim image has
no `curl` — adding one would mean installing a package purely so the healthcheck could run.

### 3.4 Traefik, not nginx with certbot

**Chosen:** Traefik v3.8, configured by container labels, with the TLS-ALPN challenge.

**Why:** certificates are requested, renewed and served without a separate certbot cron,
and TLS-ALPN is answered on port 443 which Traefik already owns — no DNS API credentials,
no webroot shared with the application. Routing lives next to the service it routes to, in
the same file, so adding a service cannot leave a proxy config behind.

**Rejected:** nginx + certbot. Better understood, more examples in the world, and the
renewal is a cron job you can read. Also two configuration languages, a shared webroot, and
a renewal path that fails silently.

**Specific choices inside it:**

- **Pinned to `v3.8`, not `v3`.** A floating major tag means an upgrade arrives on whichever
  redeploy happens to re-pull, which is not something to discover during an outage.
- **The HTTP→HTTPS redirect is set on the entrypoint**, not per router. One rule nothing can
  forget, instead of a pair of labels on every future service.
- **`exposedbydefault=false`.** A container is routed only if it asks to be, so the database
  is never routed even by accident.
- **No dashboard.** It needs `--api.insecure=true` and a published port, which would be a
  public map of every route on the box.
- **`acme.json` lives on a named volume.** It holds the certificate private keys. Lose it
  and every redeploy asks Let's Encrypt for new certificates and hits the weekly rate
  limit. The staging CA line is in the compose file, commented, for when certificates need
  debugging.
- **The Docker socket is mounted read-only — and that is still root.** Read-only prevents
  nothing meaningful; anything that can talk to the socket can start a privileged
  container. This is the single largest trust assumption in the stack, accepted because
  label-based routing is worth it on a one-person box.

### 3.5 `www` gets its own router, which only redirects

**Chosen:** a second Traefik router matching `www.<domain>` whose only job is a
`redirectregex` to the apex.

**Why a router at all, if it only redirects:** TLS is negotiated *before* any routing
happens. With no router asking for a certificate that covers `www`, Traefik serves its
self-signed default and the browser refuses the connection — the visitor gets a security
warning, not a redirect. Giving `www` a router is what gets it a certificate.

**Why redirect rather than serve the app on both names:** the session design assumes one
origin. The refresh cookie is set on the apex and `CORS_ORIGIN` lists the apex, so answering
on `www` too would hand a visitor a cookie scoped to the wrong host and fail in ways that
are painful to reproduce.

**Why two routers rather than one rule matching both hosts:** the apex router carries no
middleware at all, so a regex that misfires cannot break the path real visitors use.

**Two things that were documented wrong and are now corrected:**

- The first version of this claimed the certificate would carry both names. It does not.
  **Traefik orders a certificate per router**, and each router here has a single `Host()`
  rule, so `www` has its own single-name certificate and the apex's was left untouched.
  Two orders against the weekly limit instead of one.
- It also claimed the redirect is always a 308. **The status depends on the method:** `GET`
  gets **301**, every other method gets **308**. That is better than either uniform answer
  — 301 is the cacheable, correct response for a `GET`, and the method-rewriting hazard of
  301 only matters for requests with a body, which are exactly the ones that get 308. So a
  `POST` to `www` does arrive at the apex as a `POST`; the stated reason was simply wrong.

### 3.6 The client is bind-mounted, not baked into the image

**Chosen:** the Angular build is `rsync`ed to `/var/www/pulse/client` on the host and
mounted read-only at `/srv/client`. `CLIENT_DIST` is set **on the Compose service**, not in
`.env`.

**Why a mount:** the two repositories release on their own schedules. A frontend fix should
not require rebuilding the server image, and an `rsync` of 740 KB is faster than any image
build.

**Why `CLIENT_DIST` is not in `.env`:** the value is a path *inside* the container. A host
path there means the container cannot see it, and the server refuses to boot — the right
failure, but a confusing one if you do not know why.

**Rejected:** copying the client into the server image at build time. One artifact to
deploy, atomic version coupling between API and client, and no host state — genuinely
attractive. It was rejected because every frontend change would then need a server image
rebuild on the box.

**How it bites:** the client is state on the host that no `git pull` restores. And the
directory must exist, with an `index.html` in it, **before** `docker compose up -d` —
Docker silently creates a missing bind-mount source as an empty directory, and then
`main.ts` throws:

```
CLIENT_DIST is set but /srv/client/index.html does not exist.
```

That error is deliberately loud. The alternative was a site that 404s every page and looks
like a routing bug rather than a missing build.

### 3.7 The deep-link fallback leans one specific way

Any non-API `GET` that does not match a real file returns `index.html`, so the Angular
router can take over and a reload of `/auth` works. **Anything under `/api` is excluded**,
so an unknown API path is still a JSON 404.

That asymmetry is the whole design. A fallback that was too greedy would answer a typo'd
API call with a page of HTML, and the frontend's error handling would be very confused.
There is an end-to-end check for it: `/api/nope` must be JSON, not HTML.

### 3.8 MySQL in a container, with a named volume

**Chosen:** `mysql:8.4` as a Compose service, data on the named volume `db-data`, no
published port.

**Why a named volume:** `docker compose down` keeps the data and only `down -v` destroys
it. That volume is the only thing in this project that cannot be rebuilt from the
repository.

**Why no `ports:`** — publishing 3306 would put the database on the public internet. To
inspect it from a GUI, tunnel over SSH instead:

```
ssh -L 3306:127.0.0.1:3306 pulse
```

**The healthcheck asks the server, not the port.** MySQL accepts TCP connections seconds
before it can answer a query, so "the port is open" is not readiness. It runs `mysqladmin
ping`, and it uses `CMD-SHELL` rather than `CMD` because the password comes from an
environment variable and the exec form has no shell to expand it.

**How it bites:** `MYSQL_DATABASE`, `MYSQL_USER` and the passwords apply **only on a
first boot against an empty volume**. Changing `DB_NAME` later does nothing to an existing
volume, so a rename means a manual `CREATE DATABASE`, not a restart. Also `MYSQL_USER`
cannot be `root` — the image refuses to boot. That constraint is quietly useful: because
the container is healthy, we know the app is *not* connecting as root, without reading
`.env`.

### 3.9 `synchronize` in development, migrations in production

**Chosen:** `synchronize: NODE_ENV !== 'production'` and `migrationsRun: true` in
production.

**Why:** `synchronize: true` rewrites the schema to match the entities on every boot. On a
throwaway dev database that is a convenience; on a real one it is data loss, because a
renamed or removed property drops the column and the rows in it go with it. In production,
pending migrations apply at boot instead, so the app can never serve against a schema older
than the code.

**How it bites:** the dev database never has migrations run against it, so its `migrations`
table stays empty. That is expected, not a problem. And generating a migration diffs the
entities against a **live** database, so you need one to connect to — generate against an
empty scratch database, or you get "No changes".

### 3.10 Configuration is validated at boot, and namespaced

**Chosen:** a single `.env`, validated by `validateEnv` at startup, with every database key
prefixed `DB_`, and `NODE_ENV` **required**.

**Why `DB_` prefixes:** `@nestjs/config` does not override variables already present in the
environment, so an unprefixed `HOST` or `USER` would silently lose to the OS or CI.

**Why `NODE_ENV` is required rather than defaulted:** both the CORS allowlist and the
refresh cookie's `secure`/`SameSite` flags key off it. An unset value would silently accept
every loopback origin *and* ship the cookie without `Secure`. It fails at boot instead.

**Why validate at all:** a missing or malformed key becomes a clear startup failure rather
than a connection error at 3am.

### 3.11 Rate limiting is global, and `TRUST_PROXY` decides who gets counted

**Chosen:** `ThrottlerGuard` as an `APP_GUARD` with two budgets — a generous 120/min
default and a strict 10/min on `signup` and `signin` — plus `TRUST_PROXY=1`.

**Why global:** a new controller is limited the moment it exists, and opening a hole is an
explicit `@SkipThrottle()`. Same reasoning as the global auth guard: the safe state is the
default.

**Why `refresh` keeps the default budget:** it fires on every page load, and refresh-token
reuse detection punishes a replayed token far more precisely than a rate limit could.

**Why `TRUST_PROXY=1`:** it is the number of reverse proxies in front of the app. Unset
behind Traefik, every request looks like it came from Traefik and all callers share one
bucket — a few sign-in attempts would lock out every visitor. Set with no proxy, a client
can forge `X-Forwarded-For` and get a fresh bucket per request. **Both fail silently**,
which is why it is explicit rather than inferred from `NODE_ENV`.

This was verified in production: the 11th sign-in attempt returned 429 while the site
stayed up for everyone else, which is only possible if per-IP counting works.

**How it bites:** counting is in memory, so each process counts alone and a restart forgets.
Correct for one instance; the day a second one exists the effective limit silently doubles.

`GET /api/health` is exempt, because monitoring polls it on a fixed interval and throttling
it would turn routine monitoring into an outage report.

### 3.12 Log rotation, before it was needed

**Chosen:** every service shares one `json-file` logging policy via a YAML anchor — 10 MB
per file, 3 files.

**Why:** Docker's default driver grows without limit, and a full disk takes the whole box
down with it, database included. This is the cheapest line in the compose file and the one
most likely to have saved an incident nobody will ever see.

### 3.13 Backups: five decisions inside one script

`ops/backup-db.sh` runs on the **host** from cron, not inside a container — a backup that
lives inside the thing it is backing up dies with it.

| Choice | Why |
|---|---|
| `--single-transaction` | A consistent InnoDB snapshot without locking tables, so the app keeps serving. Without it you choose between downtime and a dump whose tables come from different moments — rows referencing rows that are not in the dump. |
| `--no-tablespaces` | Skips the one statement needing the `PROCESS` privilege, so the script still works if it is ever run as the app user instead of root. |
| The password is read **inside** the container | It appears in neither the script, the crontab, nor `ps` on the host. The `mysqldump` warning about command-line passwords is unavoidable and harmless here: that command line exists only inside the db container, where anyone who can read it can already read the environment variable. |
| Write to `.partial`, then `mv` | A rename is atomic, so every file in the backup directory is a complete dump. Otherwise a crash halfway leaves something that looks exactly like a backup until the night you need it. |
| Verify `-- Dump completed` | `mysqldump` can exit **0** having written a truncated file — broken pipe, disk full. That trailing marker is the only honest proof it finished. |

Two more, outside the dump itself:

- **`umask 077`.** The dump contains every bcrypt password hash and refresh-token hash in
  the system. 0600 files in a 0700 directory.
- **Retention runs last, and only after verification.** A failed backup must never also
  delete the history that is still good.

**The schedule** is `30 3 * * *` — 03:30 **UTC**, since the server runs UTC. Three details
in that crontab line are each a way cron jobs normally fail: absolute paths (cron has a
near-empty `PATH` and reads no shell profile), output redirected to a log (otherwise cron
mails it to a mailbox that does not exist), and `docker compose exec -T` inside the script
(cron has no TTY).

**Off-site.** A backup on the same disk as the database is not a backup — one failed disk
takes both. Dumps are pulled to the Mac with `rsync`. Hostinger has no managed object
storage, so a bucket was not an option without self-hosting one; their plan does include
weekly VM snapshots, which is a different tool: good for "the box is gone", useless for "I
need last Tuesday's `beats` table".

**Rehearsed.** The restore was performed into a scratch database, not over the live one,
while the dump was still schema-only and a mistake cost nothing. A backup you have never
restored is a hope.

**A dead-man's switch.** The log nobody reads cannot tell you the backup *stopped*
happening. The cron line ends with `&& curl …hc-ping.com/<uuid>`, so the ping fires only on
a zero exit. A failed verification, a broken Docker, a box that is off, or cron never
running all produce the same thing — silence — and healthchecks.io alerts on silence after
an hour's grace.

### 3.14 Monitoring, and a trap in our own health endpoint

`GET /api/health` is `@Public()` (something that needs a token cannot answer "are you
alive?" when auth is what broke), `@SkipThrottle()`, and does a **real** `SELECT 1` rather
than trusting `isInitialized`, which stays true after the database goes away.

**The trap:** when the database is down the endpoint still returns **HTTP 200**, with
`status: "degraded"` and `database: "down"` in the body. That is deliberate — it
distinguishes "the app is dead" from "the app is up but degraded" — but it means a monitor
checking only the status code would stay green through a total database outage.

So the monitor must be a **keyword** check on `"database":"up"`, not a status check. One
check then covers all three failures: no response (box down), connection refused or 502
(app down), 200 without the keyword (database down).

The container's own `HEALTHCHECK` *does* read the body and exits non-zero on `degraded`, so
Docker will mark the app unhealthy when the database goes away. But nothing acts on that:
`restart: unless-stopped` restarts a container that *exits*, not one that is merely
unhealthy, and there is no orchestrator here to replace it. The healthcheck is therefore a
diagnostic you can see in `docker compose ps` — not an alert, and not a recovery.

Two related choices: SSL expiry alerts are worth switching on, because Traefik's renewal can
fail silently for weeks; and the monitor must not be self-hosted on that VPS, because a
monitor that dies with the thing it watches tells you nothing.

### 3.15 SSH: key-only, and the ordering rule that matters

**Chosen:** `PermitRootLogin no`, `PasswordAuthentication no`,
`KbdInteractiveAuthentication no`, delivered as `/etc/ssh/sshd_config.d/00-hardening.conf`.

**Why a drop-in named `00-`:** Debian and Ubuntu put `Include /etc/ssh/sshd_config.d/*.conf`
at the **top** of `sshd_config`, and sshd uses the **first** value it finds for each
directive. Included files are therefore read first, and among them glob order decides — so
`00-hardening.conf` beats `50-cloud-init.conf`. Editing the main file lower down is correct
and loses.

**Why `KbdInteractiveAuthentication no` as well:** without it, PAM can still offer an
interactive password exchange, which is password authentication wearing a different hat.

**Why `sshd -T` is the only honest check:** it prints the *effective* configuration after
all files and defaults. Grepping `sshd_config` tells you what you typed, which is a
different question. This mattered: the hardening from the tutorial had **never taken
effect** — `sshd -T` returned `yes` for all three — and the evidence had been visible for
days in sshd's own rejection message, `Permission denied (publickey,password)`, where
`password` is the server advertising that it accepts them.

**`IdentitiesOnly yes`** in `~/.ssh/config`. Without it ssh offers every key in the agent
before the one you named, and the server counts each as a failed attempt — enough keys and
you hit `MaxAuthTries` and are refused while holding the right key.

**How it bites:** with password authentication off, the key is the only way in. The
break-glass path is Hostinger's hPanel browser terminal, which bypasses sshd entirely. The
key's passphrase belongs in a password manager *and* the macOS Keychain
(`ssh-add --apple-use-keychain`) — two independent copies, because during this work the
original key's passphrase was genuinely lost and a new key had to be installed through the
hPanel console.

`authorized_keys` must be `0600` inside a `0700` directory owned by the user, and every
parent directory must not be group- or world-writable, or sshd ignores the file. It fails
with the same message as a wrong key, which is why `journalctl -u ssh` is the first place
to look.

### 3.16 `ufw` is defence in depth, not the firewall

Ports 22, 80 and 443 are open; nothing else answers. But that is mostly because nothing else
is *published* — Docker's iptables rules are consulted before `ufw`'s, so a `ports:` entry
is reachable from the internet even with a `ufw deny` for it. `ufw` protects anything else
installed on the box later, not the containers.

### 3.17 Removing Dokploy before deploying

The VPS arrived with Dokploy already installed, holding ports 80 and 443 as a Docker Swarm
stack plus a standalone `dokploy-traefik` container. `docker compose up -d` would have
failed with "port is already allocated".

Two things worth remembering from removing it: a Swarm task cannot be removed with
`docker rm`, because the orchestrator immediately recreates it — `docker service rm`
removes the declaration. And `docker swarm leave --force` is what finally removes the
overlay networks. `docker system prune -af --volumes` was deliberately *not* used; it would
have taken the database volume with it.

### 3.18 CI runs `lint:check`, not `lint`

`pnpm lint` passes `--fix`, so an auto-fixable violation gets rewritten inside the runner
and the job exits 0 — the build goes green while the committed code stays unformatted.
Non-fixable errors fail either way; it is the fixable ones that would slip through.

CI needs no MySQL and no `.env`: the unit suite uses in-memory fakes and the e2e module
supplies its own `ConfigService`.

---

## 4. Tools: what was picked and what was rejected

| Job | Picked | Why it, over the alternative |
|---|---|---|
| Host | Hostinger VPS KVM 2 | Already owned; full root access, which is the point |
| OS | Ubuntu 24.04 LTS | Long support window, the most documented target |
| Orchestration | Docker Compose | The whole stack in one readable file, in the repo |
| Base image | `node:24-bookworm-slim` | Matches `.nvmrc`; slim drops ~700 MB of unused OS |
| Package manager | pnpm 10.33, pinned via `packageManager` | Already the project's; `--frozen-lockfile` in CI and image builds |
| Reverse proxy / TLS | Traefik v3.8 | Certificates and routing from labels; no certbot cron, no shared webroot |
| Certificate authority | Let's Encrypt via TLS-ALPN | No DNS API credentials; answered on a port Traefik already owns |
| Database | MySQL 8.4 in a container | Matches the project's existing TypeORM setup; `utf8mb4` by default |
| Schema management | TypeORM migrations at boot | The schema can never be older than the code |
| Backups | `mysqldump` + gzip + cron | Logical dumps restore table-by-table; snapshots cannot |
| Backup alerting | healthchecks.io | Alerts on *silence*, which is the failure a log cannot report |
| Uptime monitoring | UptimeRobot keyword check | Off-box, free tier, and keyword matching is required here (§3.14) |
| Log rotation | Docker `json-file`, 10 MB × 3 | Built in; no logrotate config to forget |
| Firewall | `ufw` | Simple, and honest about what it does not cover (§3.16) |
| CI | GitHub Actions | Already the repo's host; needs no services |

Rejected, with the reason:

- **Dokploy** — was pre-installed and removed. A PaaS layer on your own VPS; it owns 80/443
  and its own Traefik, and would have hidden the layer being learned.
- **Watchtower** — the compose block exists, commented. Automatic image updates need a
  *pulled* image, so `build: .` would have to become a registry pull, and it means
  migrations applying unattended on every push. The explicit alternative is a CI step that
  SSHes in.
- **Kubernetes** — one box, one replica.
- **Managed database** — see §3.1.
- **nginx + certbot** — see §3.4. Still documented in DEPLOY.md as the pm2 path.
- **Docker secrets** — considered for the database password. On a one-admin box it buys
  nothing: anyone who can read `secrets/db_password.txt` can read `.env`, and anyone in the
  `docker` group is effectively root. It would also need `_FILE` support added to
  `validateEnv`. File permissions on `.env` matter more than the mechanism.
- **Self-hosted Uptime Kuma** — would die with the thing it monitors.

---

## 5. What went wrong, and what it taught

The failures are the most reusable part of this document.

**A placeholder inside a runnable command got run verbatim.** A setup command containing
`your-github-email` was handed over copy-pasteable, and it was pasted. The global git
identity became that literal string and a commit had to be re-authored. *Lesson: never put
a placeholder inside a command meant to be run. Prompt for the value, or read it from
somewhere.*

**The hardening that was never applied.** `sshd -T` showed `yes` for root login and
password authentication days after the tutorial chapter was followed. The config edit was
correct; an `Include`d file read earlier won. *Lesson: verify the effective state, not the
file you edited. And read error messages closely —* `Permission denied (publickey,password)`
*had been naming the problem all along.*

**Two separate quoting failures.** `ssh host 'cd … && docker compose exec db sh -c "mysql
-p\"$VAR\" …"'` has four shells eating a layer of quotes each, and it broke twice. *Lesson:
log in first and run commands with one level of quoting. The clever one-liner is not worth
the debugging.*

**The same error message, two unrelated causes.** `Permission denied (publickey)` appeared
both when the key was genuinely not installed and later when the key *was* installed and
accepted — `Server accepts key` was in the verbose log — but the client could not prompt for
its passphrase under `BatchMode=yes`. *Lesson: `ssh -vv` distinguishes "server rejected the
key" from "client could not use it". The short message does not.*

**A 404 caused by the test, not the system.** While smoke-testing Traefik, the
`tls.certresolver` label was stripped along with the ACME flags. A router on the
`websecure` entrypoint with no TLS configuration cannot match an HTTPS request, so
everything 404'd. *Lesson: when a test harness differs from production, suspect the harness
first.*

**A security alarm that was the developer's own machine.** A probe reported 3306 reachable
on localhost while `docker compose ps` showed the database unpublished. It was the Mac's own
`mysqld`, identified from its handshake version. *Lesson: confirm *which* process answers
before concluding anything is exposed.*

**A GitHub write that failed and succeeded.** `gh pr create` returned a 502 during a GitHub
outage, having already created the pull request. A blind retry would have made a duplicate.
*Lesson: a failed response is not a failed write. Check before retrying anything that
creates.*

**Three claims that were simply wrong, and how they surfaced.**

| Claim | Reality | Caught by |
|---|---|---|
| The certificate would cover both `apex` and `www` | Traefik orders one per router; `www` got its own | Reading the live certificate's SANs |
| The `www` redirect is always 308 | 301 for `GET`, 308 for everything else | Testing every HTTP method |
| The dump holds 5 `CREATE TABLE`s | 6 — the `migrations` table is in the database too | Counting them in the actual dump |

*Lesson, and the reason this file exists: a documented reason is a claim, and claims should
be checked against the running system. Two of those three were corrected only because
something was measured rather than assumed.*

**The 4 KB backup that looked empty.** `du -h` reported `4.0K` for a dump that was really
1,573 bytes — block rounding. It then looked suspiciously small anyway, which was correct:
the database genuinely had no rows yet. *Lesson: `du` rounds; `ls -l` does not.*

---

## 6. The commands, and where each one is typed

The single most confusing thing during this work was *which machine* a command runs on. The
rule: **anything beginning with `ssh` is typed on the Mac and executes on the VPS.**

`~/.ssh/config` now has a `pulse` host entry, so `pulse` means
`adi@72.61.84.20` with the right key.

### Deploy the server

```bash
# On the Mac. Runs on the VPS.
ssh pulse 'cd ~/pulse && git pull && docker compose up -d'
```

Add `--build` only when application code changed. Label, env or mount changes need no
rebuild.

### Deploy the frontend

```bash
# On the Mac, in ~/DEV/visual-sequencer. Builds locally, then pushes to the VPS.
pnpm build --configuration production && rsync -a --delete dist/pulse/browser/ pulse:/var/www/pulse/client/
```

`--delete` matters: Angular hashes filenames, so without it every deploy leaves the previous
build's chunks behind forever. The VPS never builds the frontend — it only receives it,
which is why `git pull` on the box does not update the client.

### Backups

```bash
# On the Mac. Runs on the VPS. (cron does this nightly at 03:30 UTC.)
ssh pulse 'cd ~/pulse && BACKUP_DIR=/home/adi/backups/pulse ops/backup-db.sh'
```

```bash
# On the Mac, and runs on the Mac — it reaches out and pulls.
rsync -avz --delete pulse:backups/pulse/ ~/backups/pulse/
```

### Restore drill

Log in first — this is the case where nested quoting is not worth it.

```bash
ssh pulse
```

```bash
cd ~/pulse && docker compose exec db sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" -e "CREATE DATABASE restore_test"'
```

```bash
gzip -dc ~/backups/pulse/<dump>.sql.gz | docker compose exec -T db sh -c 'exec mysql -u root -p"$MYSQL_ROOT_PASSWORD" restore_test'
```

```bash
docker compose exec db sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" -e "SHOW TABLES" restore_test'
```

Six tables means the dump is restorable. Then `DROP DATABASE restore_test`.

### Promote an admin

```bash
# On the Mac. Runs on the VPS. Sign up in the browser first.
ssh pulse 'cd ~/pulse && docker compose exec app node dist/scripts/set-role.js you@example.com ADMIN'
```

Then **sign out and in again** — the role is baked into the JWT payload, so the current
token carries the old role until it expires.

### Checks

```bash
curl -s https://sequencer-server.cloud/api/health
```

```bash
ssh pulse 'cd ~/pulse && docker compose ps && docker compose logs --tail 30 app'
```

```bash
ssh -t pulse 'sudo sshd -T | grep -E "^(permitrootlogin|passwordauthentication)"'
```

---

## 7. Still open

| Item | Why it matters |
|---|---|
| **Save a beat in production** | The last untested link in the chain: signup → access token → refresh cookie → `POST /beats`. Nothing `curl` can prove replaces one real save. |
| **Set up the UptimeRobot keyword check** | Decided and specified (§3.14), not yet created. |
| **Repeat the restore drill with real data** | The rehearsal used a schema-only dump. There are now rows worth proving restorable. |
| **An index on `beats`** | The table has only its primary key and the automatic foreign-key indexes, so `WHERE user_id = ? ORDER BY updated_at DESC, id DESC` filters then sorts in memory. Invisible at a few hundred rows; worth `(user_id, updated_at, id)` at tens of thousands. |
| **Automated deploys** | Currently manual. Either a CI step that SSHes in, or build → registry → `docker compose pull`. The Watchtower block is commented in the compose file. |
| **Local dev `.env`** | Overwritten by `cp .env.example .env` earlier and never restored. `DB_HOST=localhost`, `DB_PORT=3306`; the password is in Keychain and the JWT secrets need regenerating. |
| **The frontend README** | Still Angular CLI boilerplate. |
| **Email verification** | A prerequisite before adding Google sign-in: linking a third-party identity by unverified email is a known account-takeover path, and `users.email` is unique while `password_hash` is `NOT NULL`. An `auth_identities` table is the clean shape. |

---

## 8. Timeline

| Date | What landed |
|---|---|
| 2026-11-22 | `Dockerfile`, `docker-compose.yml`, `.dockerignore` written (first committed to `main` on 11-25 in #14) |
| 2026-11-24 | Traefik chosen over the nginx/certbot path for the Compose stack |
| 2026-11-25 | Dokploy removed; stack deployed live; TLS working; `www` redirect (#14, #15, #16); `ops/backup-db.sh` written |
| 2026-11-26 | Angular project renamed to `pulse`; client bind-mount and `CLIENT_DIST` committed (#17); frontend deployed at 10:11 UTC; container recreated 10:14 UTC |
| 2026-11-30 | Backup cron scheduled, restore rehearsed, off-site copy; SSH hardening actually applied; new key installed; `charset` verified; monitoring designed; healthchecks.io dead-man's switch |
| 2026-12-01 | This document |

---

## 9. Notes for a future documentation tool

Written down because the intent is to generalise this to other projects.

What made this document worth having, in rough order of value:

1. **The rejected alternative is more useful than the choice.** "Traefik" tells you nothing.
   "Traefik, because certbot's renewal fails silently and the routing would live outside the
   repo" tells you whether the decision still holds when your constraints change.
2. **Record how a decision fails, not just what it does.** The `down -v` note, the empty
   bind-mount, the `MYSQL_*` variables that only apply once — each one is a future outage
   that someone will now avoid.
3. **Say which machine a command runs on.** This was the single biggest source of confusion
   during the work, and it is invisible in a bare code block.
4. **Verify before writing, and date the verification.** Three claims in the first draft of
   this material were wrong, and all three were caught by measuring the running system.
   A documented reason is a claim, not a fact.
5. **Keep the corrections visible.** The `www` certificate and the 301-vs-308 entries are
   more instructive as corrections than they would have been as clean statements.
6. **Separate "how to do it" from "why it is like that".** DEPLOY.md and this file have
   different readers and different lifespans: the runbook changes when commands change, this
   changes when reasoning changes.
7. **An explicit "still open" list stops being a lie** only if it is maintained. It is the
   first section to rot.

A tool that generated this from a session would need: the commands actually run and their
real output, the decisions with their alternatives, the mistakes with their corrections, and
a final verification pass against the live system — in that order.
