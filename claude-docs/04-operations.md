---
id: operations
title: Which machine each command runs on
status: current
updated: 2026-12-01
verified: 2026-12-01
artifact: null
---

# Which machine each command runs on

> Document 4 of 6. A short reference for the one thing a bare code block never says.
> Status: **Current.** Last updated 2026-12-01.
> **`DEPLOY.md` is the authoritative runbook.** This file exists only to answer "where do I
> type this?", which was the single biggest source of confusion while deploying.

The rule: **anything beginning with `ssh` is typed on the Mac and executes on the VPS.** You
get your own prompt back when it finishes; there is no session to log into or exit.

`~/.ssh/config` has a `pulse` host entry, so `pulse` means `adi@<vps>` with the right key and
`IdentitiesOnly yes`.

| Task | Typed on | Runs on |
|---|---|---|
| Deploy the server | Mac | VPS |
| Build the client | Mac | Mac |
| `rsync` the client up | Mac | Mac → VPS |
| Run a backup by hand | Mac | VPS |
| Pull backups down | Mac | Mac ← VPS |
| Restore drill | VPS (log in first) | VPS → db container |
| Promote an admin | Mac | VPS → app container |

## Deploy the server

```bash
ssh pulse 'cd ~/pulse && git pull && docker compose up -d'
```

Add `--build` only when application code changed. Label, env or mount changes need no rebuild.

## Deploy the frontend

```bash
pnpm build --configuration production && rsync -a --delete dist/pulse/browser/ pulse:/var/www/pulse/client/
```

Run from `~/DEV/visual-sequencer`. `--delete` matters: Angular hashes filenames, so without it
every deploy leaves the previous build's chunks behind forever. The VPS never builds the
frontend — it only receives it, which is why `git pull` on the box does not update the client.

## Backups

```bash
ssh pulse 'cd ~/pulse && BACKUP_DIR=/home/adi/backups/pulse ops/backup-db.sh'
```

cron does this nightly at 03:30 **UTC**. The command above is the same line cron runs, minus
the healthchecks.io ping.

```bash
rsync -avz --delete pulse:backups/pulse/ ~/backups/pulse/
```

That one runs on the Mac and reaches out — the only command here with no `ssh` prefix.

## Restore drill

Log in first. This is the case where nested quoting is not worth it (`03-incidents.md`).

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

## Promote an admin

Sign up in the browser first — the password is yours and should not pass through a terminal.

```bash
ssh pulse 'cd ~/pulse && docker compose exec app node dist/scripts/set-role.js you@example.com ADMIN'
```

Then **sign out and in again**: the role is baked into the JWT payload, so the current token
carries the old role until it expires. And it is `node dist/scripts/set-role.js`, not
`pnpm set-role` — the runner image has production dependencies only (`D-03`).

## Checks

```bash
curl -s https://sequencer-server.cloud/api/health
```

```bash
ssh pulse 'cd ~/pulse && docker compose ps && docker compose logs --tail 30 app'
```

```bash
ssh -t pulse 'sudo sshd -T | grep -E "^(permitrootlogin|passwordauthentication)"'
```

## Changes

- **2026-12-01** — Split out of `DEPLOYMENT-DECISIONS.md`.
