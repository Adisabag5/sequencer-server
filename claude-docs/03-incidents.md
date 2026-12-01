---
id: incidents
title: What went wrong, and what it taught
status: current
updated: 2026-12-01
verified: 2026-12-01
artifact: null
---

# What went wrong, and what it taught

> Document 3 of 6. The failures from the deployment, kept because they are the most reusable
> part of it.
> Status: **Current.** Last updated 2026-12-01.

None of these cost anything permanent. They are here because each one is a mistake that is
easy to repeat and cheap to avoid once named.

## A placeholder inside a runnable command got run verbatim

A setup command containing `your-github-email` was handed over copy-pasteable, and it was
pasted. The global git identity became that literal string and a commit had to be re-authored.

**Lesson:** never put a placeholder inside a command meant to be run. Prompt for the value,
or read it from somewhere. The fix was applied immediately afterwards for `ACME_EMAIL`, which
was collected with a `read -p` prompt instead.

## The hardening that was never applied

`sshd -T` showed `yes` for root login and password authentication **days** after the tutorial
chapter was followed. The config edit was correct; an `Include`d file read earlier won
(`D-16`).

**Lesson:** verify the effective state, not the file you edited. And read error messages
closely — `Permission denied (publickey,password)` had been naming the problem all along,
because that list is what the server advertises it accepts.

## Two separate quoting failures

`ssh host 'cd … && docker compose exec db sh -c "mysql -p\"$VAR\" …"'` has four shells each
eating a layer of quotes, and it broke twice.

**Lesson:** log in first and run commands with one level of quoting. The clever one-liner is
not worth the debugging.

## The same error message, two unrelated causes

`Permission denied (publickey)` appeared both when the key was genuinely not installed and
later when the key *was* installed and accepted — `Server accepts key` was in the verbose log
— but the client could not prompt for its passphrase under `BatchMode=yes`.

**Lesson:** `ssh -vv` distinguishes "server rejected the key" from "client could not use it".
The short message does not.

## A 404 caused by the test, not the system

While smoke-testing Traefik, the `tls.certresolver` label was stripped along with the ACME
flags. A router on the `websecure` entrypoint with no TLS configuration cannot match an HTTPS
request, so everything 404'd.

**Lesson:** when a test harness differs from production, suspect the harness first.

## A security alarm that was the developer's own machine

A probe reported 3306 reachable on localhost while `docker compose ps` showed the database
unpublished. It was the Mac's own `mysqld`, identified from its handshake version.

**Lesson:** confirm *which* process answers before concluding anything is exposed.

## A GitHub write that failed and succeeded

`gh pr create` returned a 502 during a GitHub outage, having already created the pull request.
A blind retry would have made a duplicate.

**Lesson:** a failed response is not a failed write. Check before retrying anything that
creates.

## Three claims that were simply wrong

| Claim | Reality | Caught by |
|---|---|---|
| The certificate would cover both `apex` and `www` | Traefik orders one per router; `www` got its own | Reading the live certificate's SANs |
| The `www` redirect is always 308 | 301 for `GET`, 308 for everything else | Testing every HTTP method |
| The dump holds 5 `CREATE TABLE`s | 6 — the `migrations` table is in the database too | Counting them in the actual dump |

**Lesson, and the reason this folder exists:** a documented reason is a claim, and claims
should be checked against the running system. Two of those three were corrected only because
something was measured rather than assumed.

## The 4 KB backup that looked empty

`du -h` reported `4.0K` for a dump that was really 1,573 bytes — block rounding. It then
looked suspiciously small anyway, which was correct: the database genuinely had no rows yet.

**Lesson:** `du` rounds; `ls -l` does not.

## Changes

- **2026-12-01** — Split out of `DEPLOYMENT-DECISIONS.md`.
