---
id: deployment-overview
title: Deployment overview
status: current
updated: 2026-12-01
verified: 2026-12-01
artifact: null
---

# Deployment overview

> Document 1 of 6. What runs where, and the shape of it.
> Status: **Current.** Last updated 2026-12-01 (verified against the live system).

For *why* any of this is shaped the way it is, see `02-deployment-decisions.md`.
For the commands, see `04-operations.md` and `DEPLOY.md`.

## What is running

| | |
|---|---|
| Host | Hostinger VPS, KVM 2 — 2 vCPU, 8 GB RAM, 100 GB NVMe |
| OS | Ubuntu 24.04.5 LTS |
| Docker | 29.10.0 |
| Domain | `sequencer-server.cloud`, with `www` redirecting to it |
| Certificate | Let's Encrypt, issuer `YR1`, valid to 2027-02-23 |
| Containers | `traefik:v3.8`, `pulse-app` (built on the box), `mysql:8.4` |
| Uptime | continuous since 2026-11-26 10:14 UTC |
| Server timezone | **UTC** — the backup cron's 03:30 is UTC, not Israel time |
| Open ports | 22, 80, 443. Nothing else |
| SSH | key-only; root login refused; passwords refused |

Verified responses, 2026-12-01:

```
GET  /                       200  text/html   <title>Pulse</title>
GET  /api/health             200  {"status":"ok","database":"up"}
GET  /api/beats              401  (guard working)
GET  /api/nope               404  JSON, not the HTML fallback
GET  https://www…/           301  → apex
GET  http://…/api/health     301  → https
Host: nope.example.com       404  (no router matches)
```

Data at that point: 1 user (ADMIN), 1 profile, 0 collections, 0 beats.

The running container matches the committed `docker-compose.yml` —
`docker compose up -d --dry-run` reports no changes.

## The shape of it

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
Compose network and nowhere else. This is not tidiness: Docker writes its own iptables rules
which are consulted *before* `ufw`'s, so a published port is reachable from the internet
whatever the firewall says. People discover this by publishing 3306 "behind the firewall"
and finding their database on the public internet. The protection here is that there is
nothing published to expose. (See `D-16`.)

**One origin serves both the API and the client.** `/api/*` is the server, everything else
is the Angular app. No CORS to configure, the refresh cookie stays `SameSite=Lax`, one
certificate, one router. The cost is that the frontend cannot move to its own domain without
revisiting the cookie policy (`SameSite=None`, which requires `Secure`) and `CORS_ORIGIN`.
(See `D-06`, `D-07`.)

**One app replica, on purpose.** Traefik would happily load-balance several. The app is not
ready for it: `migrationsRun` applies pending migrations at boot, so N containers would race
on one database with no lock, and rate limiting counts in memory, so the 10-per-minute
sign-in budget would silently become N × 10. Scaling out means a one-shot migration step and
Redis-backed throttling first.

## How it got here

| Date | What landed |
|---|---|
| 2026-11-22 | `Dockerfile`, `docker-compose.yml`, `.dockerignore` written (first on `main` 11-25, in #14) |
| 2026-11-24 | Traefik chosen over the nginx/certbot path for the Compose stack |
| 2026-11-25 | Dokploy removed; stack deployed live; TLS working; `www` redirect (#14, #15, #16); `ops/backup-db.sh` written |
| 2026-11-26 | Angular project renamed to `pulse`; client bind-mount and `CLIENT_DIST` committed (#17); frontend deployed 10:11 UTC; container recreated 10:14 UTC |
| 2026-11-30 | Backup cron scheduled, restore rehearsed, off-site copy; SSH hardening actually applied; new key installed; charset verified; monitoring designed; dead-man's switch added |
| 2026-12-01 | Documentation written, then split into this folder |

## Changes

- **2026-12-01** — Split out of `DEPLOYMENT-DECISIONS.md`. All facts re-verified against the
  live system on the same day.
