---
id: open-items
title: Still open
status: current
updated: 2026-12-01
verified: 2026-12-01
artifact: null
---

# Still open

> Document 5 of 6. What is not done.
> Status: **Current.** Last updated 2026-12-01.
> This is the file that rots fastest. It is kept separate so updating it is a one-line change
> rather than an edit inside a narrative.

| Item | Why it matters |
|---|---|
| **Save a beat in production** | The last untested link in the chain: signup → access token → refresh cookie → `POST /beats`. Nothing `curl` can prove replaces one real save. |
| **Create the UptimeRobot keyword check** | Decided and specified (`D-15`), not yet created. Must be a keyword check on `"database":"up"`, not a status check. |
| **Repeat the restore drill with real data** | The rehearsal used a schema-only dump. There are now rows worth proving restorable. |
| **An index on `beats`** | The table has only its primary key and the automatic foreign-key indexes, so `WHERE user_id = ? ORDER BY updated_at DESC, id DESC` filters then sorts in memory. Invisible at a few hundred rows; worth `(user_id, updated_at, id)` at tens of thousands. |
| **Automated deploys** | Currently manual. Either a CI step that SSHes in, or build → registry → `docker compose pull`. The Watchtower block is commented in the compose file. |
| **Publish this folder as a page** | `.published.json` is the contract; nothing has been built from it yet. See `00-documentation-system.md`. |
| **Local dev `.env`** | Overwritten by `cp .env.example .env` earlier and never restored. `DB_HOST=localhost`, `DB_PORT=3306`; the password is in Keychain and the JWT secrets need regenerating. |
| **The frontend README** | Still Angular CLI boilerplate. Renaming the project to `pulse` changed only its heading. |
| **Email verification** | A prerequisite before adding Google sign-in: linking a third-party identity by unverified email is a known account-takeover path, and `users.email` is unique while `password_hash` is `NOT NULL`. An `auth_identities` table (provider, provider_user_id, user_id) is the clean shape, with password login becoming one provider among several. |
| **API versioning and Swagger** | Neither exists. Phase 6 of `LEARNING-PLAN.md`. |

## Done, kept here briefly so it is clear they are not pending

- Nightly verified backups with rotation, an off-site copy and a rehearsed restore (`D-13`,
  `D-14`).
- SSH hardened and verified by effective config, with a new key and a break-glass path
  (`D-16`).
- `utf8mb4` confirmed at database, table and column level, and proven with a 4-byte
  round-trip.
- First admin created and promoted.

## Changes

- **2026-12-01** — Split out of `DEPLOYMENT-DECISIONS.md`.
