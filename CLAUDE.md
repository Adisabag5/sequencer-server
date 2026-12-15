# CLAUDE.md — sequencer-server

Learning project: a small NestJS REST server. Owner: Adi. Goal is learning Nest
fundamentals (modules / controllers / services / DI / DTOs / TypeORM), not production.

It is the backend for **Pulse** (`~/DEV/visual-sequencer`), an Angular + Tone.js step
sequencer for making beats. The server owns identity, profiles, and saved work; the
frontend owns the pattern format.

**How to use this file:** it is the index. Read it first, then open only the 1–3 files
you need from the map below. Do not scan `src/` or run `find`. Never read
`node_modules/`, `dist/`, `pnpm-lock.yaml`.

**The other docs, and when to open them:**

| File | Open it |
|---|---|
| `DEPLOY.md` | For a deployment or ops task. The runbook: commands, not reasoning. |
| `LEARNING-PLAN.md` | When planning what to build next. |

The long-form record of *why* the deployment and the design are shaped the way they are
lives outside the repository, in a document Adi maintains by hand. Nothing in this project
depends on it, and no task needs it: every rule that affects code is in this file.

## Stack

Node 24 LTS (`.nvmrc`) · TypeScript 5.7 (ESM `nodenext`, `strictNullChecks` on, `noImplicitAny` off)
NestJS 11 · TypeORM + MySQL (`mysql2`) · `@nestjs/config` · `@nestjs/swagger` 11 · `bcrypt`
· `passport-google-oauth20` · `passport-apple`
· `class-transformer` +
`class-validator` · `@nestjs/jwt` + `@nestjs/passport` + `passport-jwt` · Jest + Supertest
· pnpm 10.33 (pinned via `packageManager`)

## Commands (run from repo root)

| Task | Command |
|---|---|
| dev (watch) | `pnpm start:dev` |
| build / prod | `pnpm build` / `pnpm start:prod` |
| unit tests | `pnpm test` (Jest, `rootDir: src`, `*.spec.ts`) |
| e2e | `pnpm test:e2e` (`test/jest-e2e.json`) |
| lint / format | `pnpm lint` / `pnpm format` (prettier: single quotes, trailing commas) |
| lint without fixing | `pnpm lint:check` — what CI runs |
| typecheck everything | `pnpm typecheck` (or `npx tsc --noEmit`; `pnpm build` skips `*.spec.ts`) |
| scaffold | `nest g resource <name>` |
| promote/demote a user | `pnpm set-role <email> <ADMIN\|USER>` |
| move dev password hashes into `auth_identities` | `pnpm backfill-identities` — **once, before the first `start:dev`** after the identities change |
| run pending migrations | `pnpm migration:run` |
| list migration state | `pnpm migration:show` |
| undo the last migration | `pnpm migration:revert` |
| write a new migration | `pnpm typeorm migration:generate src/migrations/<Name>` |
| run app + MySQL in Docker | `docker compose pull && docker compose up -d` (see DEPLOY.md) |
| roll the deployed image back | set `APP_IMAGE=` in `.env` **on the VPS**, then `docker compose up -d` |
| build the image alone | `docker build -t sequencer-server .` |
| back up the DB (on the VPS) | `ops/backup-db.sh` — dump, verify, rotate; from cron |

In the production image there is no `pnpm` and no `ts-node` — only `dist/`. So the
container form of a script is `node dist/scripts/set-role.js <email> ADMIN`.

## File map

Feature folders follow the convention below, so only the entries whose purpose the path
does not already give are annotated.

```
src/
  main.ts                  bootstrap order: /api prefix, ValidationPipe, serializer, filter,
                           Swagger, static client
  app.module.ts            ConfigModule(validated) + TypeOrmModule.forRootAsync + feature modules
  app.controller.ts        GET / (@Public)
  health/                  GET /api/health — public, and a real DB round trip
  migrations/              versioned schema SQL; production runs these at boot
  config/
    api-prefix.ts          API_PREFIX + API_VERSION — one source for the prefix, the
                           version AND the cookie Path
    env.validation.ts      validateEnv(); fails boot on a bad .env
    data-source.ts         for the TypeORM CLI only — the app uses forRootAsync
    throttle.ts            the default budget and the strict auth one
    payload.ts             the beat data cap and the JSON body limit, which must agree
    verification.ts        the verification token's size and 24h lifetime
    load-dotenv.ts         reads .env for the decisions made BEFORE ConfigModule exists
    legacy-password-column.ts   refuses to boot while users.password_hash still exists,
                           because synchronize would drop it and every hash in it
    data-source-factory.ts      connects with synchronize off, runs that check, and only
                           then rewrites the schema; destroys the pool on any failure
    cors.ts                loopback only when NODE_ENV is development or test
    swagger.ts             DOCS_PATH + the Bearer/cookie schemes; dev and test only
  common/
    pagination.ts          paginate() + buildMeta(); the Paginated<T> shape
    filters/all-exceptions.filter.ts   one error shape; hides non-HTTP errors, logs 5xx
    dto/pagination-query.dto.ts        ?page= &limit=
    dto/page-meta.dto.ts               the documented `meta`; implements PageMeta
    decorators/api-paginated-response.decorator.ts   documents {items, meta}
  scripts/set-role.ts      promote/demote out of band; app context, no HTTP listener
  scripts/backfill-password-identities.ts   runs the identities migration's up() against a
                           dev database, which migrations do not manage
  mail/                    MailService — Resend over fetch; a logged NO-OP without an
                           API key, which is what lets signup send mail in tests
  auth/                    module, controller, service, dto/, entities/, plus:
    cookies.ts             REFRESH_COOKIE name + httpOnly/SameSite/Path options, and the
                           breadcrumb that carries the client's API base across OAuth
    email-address.ts       sameAddress(); two decisions turn on it, so it is not copied
    email-verification.service.ts   issues/redeems the confirmation links
    entities/refresh-token.ts   one row per session; sha256 hash, expiry, revoked_at/reason
    entities/email-verification-token.ts   same shape; sha256 hash, expiry, used_at
    entities/auth-identity.ts   one row per provider; the password hash lives HERE
    enums/auth-provider.enum.ts   AuthProvider.PASSWORD | GOOGLE | APPLE
    external-identity.service.ts   links/creates from a provider profile — the GATE
    external-sign-in-error.ts   the refusal codes the client is redirected with — a
                            contract with Pulse; renaming one breaks the deployed client
    oauth-callback.filter.ts    turns EVERY callback failure into a 302 back to Pulse
    oauth-state.store.ts    the OAuth `state`, in a cookie — no session store
    google-auth.module.ts   DYNAMIC: registers the routes only if the creds exist;
                            registered from AppModule, and imports AuthModule
    google-auth.controller.ts   GET /auth/google + /callback; redirects, no token in URL
    strategies/google.strategy.ts   'google' — the OAuth dance, nothing else
    guards/google-auth.guard.ts     named, so a test can override it
    apple-auth.module.ts    DYNAMIC, same bargain as Google's; keyed on APPLE_*
    apple-auth.controller.ts    GET /auth/apple + POST /callback (Apple form-POSTs)
    strategies/apple.strategy.ts    'apple' — reads the id_token only; verify arity 6
    guards/apple-auth.guard.ts      named; answers Apple's posted `error` itself
    strategies/jwt.strategy.ts          'jwt' — Bearer header, access secret
    strategies/jwt-refresh.strategy.ts  'jwt-refresh' — reads the cookie, refresh secret
    guards/jwt-auth.guard.ts            the global guard; lets @Public() through
    guards/jwt-refresh.guard.ts         protects /auth/refresh + /auth/signout
    decorators/           @Public(), @CurrentUser() -> {id,email,role}
    enums/roles.enum.ts   Role.ADMIN / Role.USER
  profile/                 entity: 1:1 User, unique username. Service allocates the username.
                           findMine() attaches emailVerified; findByUserId() does not.
  collection/              entity: unique (user_id, name). Every method scoped by userId.
  beat/                    entity: json `data`. Service checks ownership, data.version, size.
  user/                    the DB-backed "learn persistence" module.
                           user.service: findByEmail() returns null, never 404 — login needs that;
                           findForPasswordLogin() returns the user AND the hash, or null.
                           user.entity: NO password_hash — see auth/entities/auth-identity.ts.
test/                      app.e2e-spec.ts and auth.e2e-spec.ts; neither needs a live DB
Dockerfile                 two-stage image (build, then dist + prod deps only)
docker-compose.yml         Traefik (TLS) + app + MySQL 8.4; only Traefik publishes a port.
                           The app image is PULLED from GHCR, never built here
.github/workflows/
  ci.yml                   every PR and push to main: lint:check, typecheck, both suites, build
  deploy.yml               after CI is green on main: build -> GHCR -> approval -> the VPS pulls
ops/backup-db.sh           host-side mysqldump -> gzip -> verify -> rotate; cron on the VPS
```

## Routes

| Method | Path | Handler | Notes |
|---|---|---|---|
| GET | `/api/v1` | AppController.getHello | `@Public()` |
| GET | `/api/v1/health` | HealthController.check | `@Public()`; `{status, uptimeSeconds, database}` |
| GET | `/api/docs` | Swagger UI | **not a Nest route**; development and test only |
| POST | `/api/v1/auth/signup` | AuthService.signup | `@Public()`; 201 + `{access_token, user}`; 409 on duplicate |
| POST | `/api/v1/auth/signin` | AuthService.signIn | `@Public()`; **200** (nothing created); 401 on bad credentials |
| POST | `/api/v1/auth/refresh` | AuthService.refresh | `@Public()` + `JwtRefreshGuard`; **200**; rotates the cookie |
| POST | `/api/v1/auth/signout` | AuthService.signOut | cookie-authenticated; revokes **this** session only |
| POST | `/api/v1/auth/verify-email` | EmailVerificationService.verify | `@Public()`; **200**; one 400 for unknown/expired/used |
| POST | `/api/v1/auth/resend-verification` | resendTo | `@Public()`; **200** whatever the address; strict budget |
| GET | `/api/v1/auth/google` | GoogleAuthGuard | `@Public()`; 302 to Google. **Only if configured** |
| GET | `/api/v1/auth/google/callback` | ExternalIdentityService.signIn | `@Public()`; **always 302**: `/auth/callback` + refresh cookie, or `?error=<code>` |
| GET | `/api/v1/auth/apple` | AppleAuthGuard | `@Public()`; 302 to Apple. **Only if configured** |
| POST | `/api/v1/auth/apple/callback` | ExternalIdentityService.signIn | `@Public()`; a **POST** (`form_post`); always 302, as Google's |
| GET | `/api/v1/profiles/me` | ProfileService.findMine | own profile, **plus `emailVerified`** |
| PATCH | `/api/v1/profiles/me` | update | 409 if the username is taken |
| GET | `/api/v1/profiles/:username` | findByUsername | 404 if missing |
| POST | `/api/v1/collections` | CollectionService.create | 409 on a duplicate name for that user |
| GET | `/api/v1/collections` | findAllForUser | only the caller's; **paginated** |
| GET/PATCH/DELETE | `/api/v1/collections/:id` | | 404 if missing, **403** if not yours; DELETE is 204 |
| POST | `/api/v1/beats` | BeatService.create | 400 unless `data.version` is a positive int |
| GET | `/api/v1/beats` | findAllForUser | `?collectionId=` filters; **paginated** |
| GET/PATCH/DELETE | `/api/v1/beats/:id` | | 404 if missing, **403** if not yours; DELETE is 204 |
| POST | `/api/v1/user` | UserService.create | hashes password (bcrypt, 10 rounds); 409 on duplicate email |
| GET | `/api/v1/user` | findAll | **paginated** |
| GET | `/api/v1/user/:id` | findOne | 404 if missing |
| PATCH | `/api/v1/user/:id` | update | 404 if missing, 409 on duplicate email; re-hashes `password` |
| DELETE | `/api/v1/user/:id` | remove | 404 if missing |

**Everything the server answers lives under `/api`** (`setGlobalPrefix`). Pulse is served
from the same origin in production, so without the prefix the Angular route `/auth` and the
API's `/auth/*` endpoints would share a path. `API_PREFIX` lives in `config/api-prefix.ts`
because the refresh cookie's `Path` must track it — a cookie on the wrong path is sent on no
request at all, which reads as a broken session rather than a broken path.

**And under `/api/v1`** (`enableVersioning`, URI type). `defaultVersion` is
`[API_VERSION, VERSION_NEUTRAL]`, which is what makes the version retroactive without a
flag day: every controller is v1 with no `@Controller({ version })` anywhere, *and* every
route still answers on its old unversioned path, so a Pulse tab open across the deploy
keeps working. The alias is a transition — new code is written against `/api/v1`, and the
OpenAPI document lists only those paths (`dropAliasPaths` in `config/swagger.ts`) because
documenting all 20 endpoints twice is worse than not documenting them.

`API_VERSION` lives next to `API_PREFIX` for the same reason the prefix is there at all:
the version is half of the refresh cookie's `Path`.

**The cookie's `Path` follows the request, and this is load-bearing** (`auth/cookies.ts`).
A cookie's `Path` is matched by prefix against the request path and knows nothing about the
unversioned alias, so one pinned to `/api/v1/auth` is sent on *nothing* a client calling
`/api/auth/*` ever requests. That client is the deployed Pulse, and the alias exists
precisely so it keeps working — a fixed path would have left it refreshing with no cookie,
which reads as a dead session rather than a misplaced one. So a sign-in through
`/api/v1/auth/signin` is scoped to `/api/v1/auth` and one through the alias to `/api/auth`,
each reaching exactly the routes that client calls. Sign-out clears **both**, because a
session may have been started on either and a leftover cookie names a revoked token.

The alternative, one cookie scoped to `/api`, would ship the refresh token on every API
request — exactly what the narrow `Path` exists to prevent. Nothing is decided from
`req.path` here: by the time a controller runs, Nest has stripped the prefix and the
version, so both aliases look alike and only `originalUrl` can tell them apart.

`GET /api/health` is reached unversioned on purpose: monitoring points at a fixed URL, and
a checker that followed the version would break on the day v2 lands. `GET /api/docs` is not
a Nest route, so `enableVersioning` never touches it.

**Every `/api/v1/user/*` route is ADMIN-only** — `@Roles(Role.ADMIN)` + `RolesGuard` sit on the
controller, not on individual handlers. Pulse never calls these. Self-service account
editing belongs on a `/api/v1/user/me`-shaped route that takes the id from the token, the
way `/api/v1/profiles/me` does — never from a path parameter.

**Serving the frontend.** `CLIENT_DIST` points at the built Angular directory and the server
serves it, falling back to `index.html` for any non-API GET so deep links reach the router.
Unset, the server is API-only — which is what dev and both test suites expect. If it points
somewhere without an `index.html`, boot fails loudly rather than 404ing every page. In
Compose it is set on the service (a path *inside* the container), and the build is
bind-mounted from the host.

`id` params are **strings** end-to-end (`User.id` is `bigint`, which TypeORM maps to string).
`passwordHash` never reaches a response: `@Exclude()` on the entity + a global
`ClassSerializerInterceptor` in `main.ts`. Because `@Exclude()` is class metadata, services
must return **entity instances** (`repo.create(...)` then `save(...)`), never plain object
literals — the interceptor cannot strip fields off a plain object.

## OpenAPI docs

Swagger UI is at **`GET /api/docs`**, with the raw document at `/api/docs-json`. Wired up in
`src/config/swagger.ts` and called from `main.ts` after the pipe, interceptor and filter.

**Development and test only**, and it fails closed exactly the way CORS does — an explicit
`development`/`test` check rather than "anything that isn't production", so an unrecognised
`NODE_ENV` publishes nothing. A complete map of every endpoint and payload shape is a gift
to anyone probing the box, and the value of having it is while building.

Two things look like they should get in the way of `/api/docs`, and don't:

- **The global `JwtAuthGuard` doesn't apply.** `SwaggerModule.setup` registers its routes
  straight on the Express adapter, so they never reach Nest's router — which is where
  guards, pipes and interceptors run. No `@Public()` is needed, and there is nowhere to put
  one.
- **The `CLIENT_DIST` index.html fallback doesn't swallow it**, because that middleware
  `next()`s anything under `/api`. This is the reason `DOCS_PATH` is derived from
  `API_PREFIX`: a docs path *outside* the prefix is served the Angular index instead, which
  is verifiable — with `CLIENT_DIST` set, `/docs` returns `index.html` while `/api/docs`
  returns the UI.

**`@ApiProperty` is written by hand; the `@nestjs/swagger` CLI plugin is deliberately not
enabled.** The plugin would infer most of this from the TypeScript types, but it is a
build-time AST transform that only runs under `nest build`/`nest start`: under `ts-jest` or
`ts-node` the same DTO produces an empty schema, so what the document says would depend on
how the file was compiled. It also annotates `*.entity.ts` by default, which would put
`passwordHash` into the published schema — the one thing this must not do.

- `passwordHash` is kept out by **`@ApiHideProperty()`** on the entity. `@Exclude()` is
  class-transformer and keeps it out of *responses*; the two libraries read different
  metadata and neither implies the other.
- Update DTOs must use `PartialType` from **`@nestjs/swagger`**, not `@nestjs/mapped-types`.
  It inherits the same validation and transformation metadata *and* carries `@ApiProperty`
  across. With the wrong import the class still validates correctly but documents no fields
  at all. The direct `@nestjs/mapped-types` dependency was dropped so the wrong import is
  not there to reach for.
- The `{items, meta}` wrapper is documented by `ApiPaginatedResponse(Model)`
  (`common/decorators/`). A generic is erased before a decorator runs, so
  `@ApiOkResponse({ type: [Beat] })` would advertise a bare array — the one shape these
  endpoints never return. `PageMetaDto implements PageMeta`, so a new field on the runtime
  interface is a compile error rather than a silently stale document.
- **`@nestjs/swagger` does not read class-validator metadata**, so the rules are restated in
  the `@ApiProperty` options (`minLength`, `pattern`, `maximum`). Two places, which is the
  cost of not running the plugin.
- **A nested object's own `required` needs a class.** `@ApiProperty`'s `required` is a
  *boolean* — "is this property required" — so it cannot carry a JSON Schema
  `required: ['version']`. That is why a beat's `data` points at `BeatDataDto`
  (`beat/dto/beat-data.dto.ts`) instead of an inline object schema. It is documentation
  only: never give it `@ValidateNested()`, or `whitelist` will strip Pulse's payload.
- **A response schema is not a request schema.** `Profile.username` carries no `minLength`,
  though `UpdateProfileDto.username` requires 3+: the username allocated at signup is the
  sanitised email local part with no floor, so `a@example.com` becomes `a`. Copying the
  request's constraint onto the response would make the document lie about existing rows.

**Try it out**: sign in, copy `access_token`, Authorize, paste. `refresh` and `signout` are
documented under a cookie scheme instead — they are authenticated by the httpOnly cookie,
which JavaScript cannot set, so those two cannot be driven from the page.

## Rate limiting

`ThrottlerGuard` is an `APP_GUARD`, so a new controller is limited the moment it exists and
opening a hole is an explicit `@SkipThrottle()` — same reasoning as `JwtAuthGuard`. Two
budgets, both per client IP (`config/throttle.ts`): 120/min default, and 10/min on `signup`,
`signin` and `resend-verification` (then blocked for 5 minutes). `resend-verification` is on
the strict one because it makes the server send mail on demand — the only route here that
costs money and can be aimed at someone else's inbox. `verify-email` keeps the default: the
token is 32 random bytes, so there is nothing worth guessing, and a tight budget would only
punish someone clicking a stale link twice. Over the limit is a **429**, returned before the
credential check runs. `refresh` keeps the default budget deliberately — it fires on every
page load, and reuse detection punishes a replayed token far more precisely.
`GET /api/health` is exempt, because monitoring polls it on a fixed interval.

Counting is in memory, so each process counts alone and a restart forgets. Correct for one
instance; a second one would silently double the effective limit.

**`TRUST_PROXY`** is the number of reverse proxies in front of the app (1 behind one, unset
when Node is exposed directly). It decides what `req.ip` is, and therefore what gets
counted: unset behind a proxy, every caller shares one bucket and a few sign-in attempts
lock out everyone; set with no proxy, a client can forge `X-Forwarded-For` for a fresh
bucket each request. Both fail silently, which is why it is never inferred.

## Auth, refresh tokens & sessions

**Every route is protected by default.** `AuthModule` registers `JwtAuthGuard` as an
`APP_GUARD`, so a new controller is guarded the moment it exists; opening a route is an
explicit `@Public()`. Only `GET /api/v1`, `GET /api/v1/health`,
`POST /api/v1/auth/signup` and `POST /api/v1/auth/signin` are public — each on its
unversioned alias too.

Two tokens, two secrets. The **access token** (Bearer header, short-lived) is stateless and
cannot be revoked. The **refresh token** lives in an httpOnly cookie scoped to
`/api/v1/auth`, and every one has a row in `refresh_tokens` — which is what makes
revocation, and therefore a real `signout`, possible at all.

- Cookie flags: `httpOnly` always; `secure` when `NODE_ENV=production`; `SameSite=Lax`,
  because the app and the API share one origin. `Path=/api/v1/auth`, so ordinary API calls
  never carry it. Splitting the frontend onto its own domain would mean `SameSite=None`
  (which requires `Secure`) plus that origin in `CORS_ORIGIN`.
- **Rotation**: every `/api/v1/auth/refresh` revokes the presented token and issues a new
  one.
- **Reuse detection**: replaying a token revoked with reason `ROTATED` means two parties
  hold it, so every session for that user is revoked. A token revoked by `SIGNED_OUT` is
  just a stale client retrying — it 401s without touching other devices. That distinction
  is why `revoked_reason` exists.
- Tokens carry a `jti`, because a JWT is a pure function of (payload, secret) and `iat` has
  one-second resolution — without it, two tokens minted in the same second are identical and
  two devices would share one session row.
- Only a sha256 **hash** of the refresh token is stored, never the token.
- `signOut` revokes only the presented session; `revokeAllForUser()` is for password changes
  and reuse detection.

**Password is a provider, not a special case.** `AuthService.signIn` asks
`UserService.findForPasswordLogin(email)` for the user *and* the hash in one call, and gets
`null` for three different situations on purpose: no such address, no `PASSWORD` identity (a
Google-only account), and an identity with no hash. Signin must no more distinguish those
than it distinguishes a wrong password — otherwise it answers "does this person sign in with
Google?" to anyone who asks.

The password identity is written with **one upsert**, never read-then-insert:
`(user_id, provider)` is unique, so two first-time password writes racing would both see no
row, both insert, and the loser would get a duplicate-key 500 instead of a password change.
`UserService.update` runs the account row and the credential in **one transaction** for the
same kind of reason — separately, a failed password write left the address changed and its
verification cleared on a request that reported failure. The bcrypt hash is computed *before*
the transaction opens: 10 rounds is ~100ms of deliberate CPU, and spending it with a row
locked buys nothing.

**Every read it decides from is inside that transaction, under `FOR UPDATE`, and the new
address and the cleared `email_verified_at` go out as one explicit `UPDATE` naming both
columns.** Not `save()` on an entity read earlier: a diffed save writes only the columns it
saw change, so an `email_verified_at` that was null when the row was read is simply absent
from the statement — and a redemption committing in between then survives onto the new
address, leaving the account verified for an address nobody proved. Which is the bypass the
clear exists to close, reached from a third side (verification's own lock closes the other
two).

`UserService` owns the password identity (`setPassword`, and creating it inside `create`'s
transaction), and `AuthIdentity` is registered with `TypeOrmModule.forFeature` in
**UserModule** rather than only AuthModule. Reaching for AuthModule instead would be a
cycle: AuthModule already imports UserModule.

## Google sign-in

`GET /auth/google` redirects to Google; the callback ends with **our own** session — an
access token and a rotating refresh cookie, identical to a password sign-in. Google's token
is never stored or passed around: one session model, one revocation path.

`ExternalIdentityService` holds every decision and is provider-agnostic, so Apple adds a
strategy and changes nothing here. Three paths:

1. **Known identity** — seen this provider subject before, sign in. It deliberately does
   *not* re-check the provider's `email_verified` here; the link was established once, and
   re-deciding it every sign-in would lock someone out over a change at Google.
2. **Known email, new identity** — link the two, **but only if both sides prove the address
   *now***. Ours: the account's address is confirmed, or registering with someone else's
   address and waiting for them to use Google is a known account-takeover path — this is
   what the whole email-verification task existed to make possible (`account_unconfirmed`).
   Theirs: **the provider hosts the mailbox** (`emailHostedByProvider`; `link_required`
   otherwise). Google's `email_verified` means Google confirmed the address *once, for that
   Google account*, and it stays true after the mailbox changes hands — an ex-employee's
   work address, a lapsed domain, a Google account registered against a third-party
   address. Only for `@gmail.com`/`@googlemail.com` is it a statement about who holds the
   mailbox today, so only those link automatically; everyone else signs in with the password
   the account already has. Workspace domains are *not* trusted, though Google hosts them:
   the organisation reassigns addresses, which is exactly how a claim goes stale. The
   hosted check comes first and needs no lock. The account is re-read `FOR UPDATE` and
   both facts — still this address, still confirmed — are checked again inside the lock: the
   gate is a read followed by a write that trusts it, and `PATCH /user/:id` can change an
   address and withdraw its verification in between. `findByEmail` only answers which row to
   lock; nothing is decided from it.
3. **Unknown email** — create the account, with no password identity at all. Confirmed
   from the provider's claim **only where the provider hosts the mailbox**: nagging someone
   to confirm a Gmail address Google just confirmed would be theatre. Anywhere else the
   account starts unconfirmed and gets the same link a password signup does, sent after the
   transaction commits. That costs nothing — unconfirmed accounts work normally — while
   confirming from a stale claim would make the account one the gate above trusts.

- **Matched on the provider's `sub`, never the email.** An address can move between Google
  accounts; the subject cannot, so matching on email would eventually hand one person's
  account to another.
- **`emailVerified` is `=== true`, not truthy and not defaulted.** An absent or unexpected
  claim reads as *not verified* — failing closed costs a refused sign-in someone will
  report, while failing open reopens the takeover path.
- **Which domains a provider hosts is the strategy's decision**
  (`isGoogleHostedAddress` in `google.strategy.ts`), carried as a boolean on
  `ExternalProfile`. The service reads the flag and never a domain, so Apple's strategy
  sets it for its own relay addresses and nothing here changes.
- **Every way out of the callback is a 302 to Pulse** (`OAuthCallbackFilter`). The callback
  is the *browser* being redirected by Google, so no client code is waiting on the response:
  a JSON 401 or 409 was a raw error page Pulse could do nothing with. A failure now
  redirects to `APP_URL/auth/callback?error=<code>` and Pulse picks the words. The codes are
  in `external-sign-in-error.ts`: `cancelled`, `provider_unverified`, `no_email`,
  `account_unconfirmed`, `link_required`, `account_moved`, `failed`. The filter is
  method-scoped and `@Catch()`es everything, because failures come from the guard (a Cancel
  on the consent screen, a bad `state`) as well as the handler, and a route's filters see
  its guards' exceptions. A Cancel reaches the guard as an ordinary 401 from passport, so
  `?error=access_denied` on the request is what tells it apart. A refusal is not logged; a
  non-HTTP error or a 5xx is, with its stack, since it leaves as the bare code `failed`.
  The OAuth breadcrumb is cleared on a refusal too.
- **The callback redirects with no access token in the URL.** Appending one as a query
  param or a fragment puts a live credential in browser history, the `Referer` header and
  anything logging in between. Only the httpOnly cookie crosses; the client then calls
  `POST /auth/refresh`, which it already does on every page load.
- **The refresh cookie's `Path` comes from the request that *started* the sign-in**, not
  from the callback (`OAUTH_REFRESH_PATH_COOKIE` in `auth/cookies.ts`). For a password
  sign-in the request path *is* the client's choice, so reading it answers the question. A
  callback's path is `GOOGLE_CALLBACK_URL` — server configuration pinned in Google's console
  — and says nothing about which base the client calls: with the documented callback under
  `/api/v1`, the deployed Pulse refreshing at `/api/auth/refresh` was sent no cookie at all,
  so a sign-in that worked read as a dead session on the very next page load. So
  `GoogleAuthGuard` records the base on the way past the start route — the only place it is
  visible, since the strategy redirects from inside `canActivate` and that handler never
  runs — and the callback reads it back, validated against the two paths the server actually
  issues. It is cleared once used. `GOOGLE_CALLBACK_URL` is therefore free to use either
  prefix, which it has to be: one end is pinned in a console and the other moves when Pulse
  is redeployed.
- **The `state` parameter is checked, and kept in a cookie** (`auth/oauth-state.store.ts`).
  Without it the callback accepts any authorization code anyone presents, so a crafted
  callback URL completes the *attacker's* sign-in in a victim's browser and everything the
  victim then saves is the attacker's to read. passport's own store keeps state in
  `req.session`, and this app has no session middleware by design — so the store is
  replaced with one that uses an httpOnly cookie scoped to the callback path, single-use,
  compared in constant time. **Its method arities are load-bearing**: `passport-oauth2`
  dispatches on `store.length` and `verify.length` to decide what to pass, so a spec pins
  them at 3 and 4.
- **`GoogleAuthModule` is a dynamic module**, registering the controller and strategy only
  when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are both set. It has to be a
  registration decision, not a runtime check: `passport-google-oauth20` throws on an empty
  `clientID`, so a strategy built without credentials fails the whole boot. Unconfigured,
  the routes 404 — the honest answer.
- **It is registered from `AppModule`, and imports `AuthModule`** — not registered inside
  `AuthModule`. The controller needs `ExternalIdentityService`, and a provider is visible
  only to a module that *imports* the one exporting it; being imported *by* that module
  gives it nothing. Inside `AuthModule` it could not import back without a cycle, so a
  configured boot died with "Nest can't resolve dependencies of the GoogleAuthController"
  while every unconfigured machine — every dev box, both suites, CI — stayed green. A spec
  now compiles the *configured* module, mocking only the database connection and passport's
  options so that a missing provider is an error rather than a mock.
- **`register()` loads `.env` itself** (`config/load-dotenv.ts`). A `static register()` runs
  while the module graph is being built, before `ConfigModule` is instantiated, so
  `process.env` holds only what the shell exported: credentials put in `.env` the normal way
  were invisible and the routes silently did not exist. An already-set variable always wins,
  matching `@nestjs/config`, so the registration decision and `validateEnv` cannot be made
  from different values.
- `GoogleAuthGuard` is a named class rather than `AuthGuard('google')` inline, because that
  call returns a new class each time and leaves nothing for `overrideGuard()` to target.

## Apple sign-in

The same shape as Google — `AppleAuthModule`, a named guard, a strategy that fills in an
`ExternalProfile`, the same `ExternalIdentityService` gate and the same
`OAuthCallbackFilter` — with four differences, each of them a trap:

- **The callback is a POST.** Apple uses `response_mode=form_post`. So the state cookie and
  the refresh-path note are `SameSite=None; Secure` (a Lax cookie is not sent on a
  cross-site POST), and `authorizationParams` deletes the `state` passport-apple sets for
  itself, or passport-oauth2 skips the state store entirely.
- **There is no `APPLE_CLIENT_SECRET`.** Apple's secret is an ES256 JWT that expires within
  six months; passport-apple signs one per token exchange from `APPLE_PRIVATE_KEY`.
- **Identity comes from the id_token alone** — the one from Apple's token endpoint. The
  `user` form field (name, and email on a first authorization) is part of the body the
  browser posts, so it is forgeable; only the display name is read from it. The verify
  callback must have **six** parameters, or passport-oauth2 drops the slot the id_token is in.
- **`emailHostedByProvider` is true only for `icloud.com`, `me.com`, `mac.com`.** A
  private-relay address (`@privaterelay.appleid.com`) is not the person's own, so it never
  links onto an existing account — the match is refused with `link_required`. A relay
  account we created signs back in through its `sub`, like any other.

Two things passport gets wrong about Apple's callback are handled in `AppleAuthGuard`:
Apple **posts** `error=user_cancelled_authorize` on a Cancel, and passport-oauth2 reads
`error` from the query only (passport-apple's copy into `req.query` is a no-op under
Express 5), so unhandled a Cancel would start a fresh authorization; the guard refuses it
as `cancelled` instead. And passport-apple runs a bare `JSON.parse` on the `user` field, so
the guard drops an unparseable one first.

**Never run against Apple.** #29 is blocked on a paid Apple Developer account; no live flow,
real id_token or token exchange has been executed.

## Email verification

Signup mails a confirmation link; `POST /auth/verify-email` redeems it and sets
`users.email_verified_at`. **An unverified account works completely normally** — that was
the explicit call. Blocking is safer and worse to use, and it is not what the verification
is *for*: the point is to have a provable address before a Google or Apple identity is
linked by matching one. Pulse reads `emailVerified` off `/profiles/me` and nags.

- **The token is bound to the address it was mailed to**, not just to the user row. Without
  that, a link outstanding while the address changes — an admin edit through
  `PATCH /user/:id` — would confirm the **new** address, which nobody proved. That is the
  same bypass `UserService.update` clears `email_verified_at` to close, approached from the
  other side, so redemption requires the account to still have `email_verification_tokens.email`
  (compared case-insensitively, by `auth/email-address.ts`). A mismatch is the same generic
  400 as everything else.
- **And that comparison holds the row while it decides** — the account is re-read
  `FOR UPDATE` inside the transaction. The check is a read of the address followed by a
  write that trusts it, and `PATCH /user/:id` commits a new address in its own transaction:
  unlocked, the interleaving is read old address → admin commits new one → confirm, and the
  account ends up verified for an address nobody proved. Which is the bypass the comparison
  was added to close, arrived at from a third side.
- **Redeeming and confirming are one transaction, and the claim is conditional.**
  `used_at IS NULL` is part of the `UPDATE`, so of two clicks arriving together exactly one
  updates a row — checking `usedAt` in JavaScript first would let both through. And a
  failure between burning the token and setting `email_verified_at` rolls both back, rather
  than spending the link and leaving the address unconfirmed with nothing to retry with.
- **The token is a row, not a JWT** (`email_verification_tokens`), the same shape as
  `refresh_tokens` and for the same reason: a link sitting in a mailbox is a bearer
  credential. Only a sha256 hash is stored, `used_at` makes it single-use, and it expires
  in 24h (`config/verification.ts`). A JWT with those properties needs a revocation table
  anyway, at which point the table *is* the design.
- **Unknown, expired and already-used all return the same 400**, and `resend-verification`
  answers identically whether the address is unknown, pending or already confirmed. Same
  reasoning as signin's generic 401: an honest answer turns a public route into a list of
  who has registered.
- **`resend-verification` answers before it does the work**, because identical bodies were
  not enough. Only a pending account did a token write and an HTTP round trip to Resend, so
  the response took measurably longer for one — and the route answered "does this address
  have an unconfirmed account here?" in its timing instead of its text. So the request is
  queued unconditionally and eligibility is decided off the request path. The strict rate
  limit is what keeps that queue bounded, which is why it needs no worker and no backing
  store; **`beforeApplicationShutdown` drains it**, so a SIGTERM does not lose a link
  mid-send. That phase, not `onApplicationShutdown`: TypeORM destroys the connection pool
  in the latter too, and nothing orders two providers inside one phase, so draining there
  races the teardown and an accepted delivery can lose its connection while writing its
  token row. The earlier phase still has the pool open — and still has the HTTP server
  listening, which is why a flag goes up first and work arriving mid-drain is dropped
  rather than queued for nothing to wait for. The response is unchanged either way, so the
  route stays as timing-blind as it was.
  `EmailVerificationService.settled()` exists for the tests, which have to wait for work the
  request is specified not to wait for — a timeout there would be a flaky test dressed up as
  a passing one.
- **Changing an email clears `email_verified_at`** (`UserService.update`). Without it the
  whole thing is bypassable — confirm an address you own, then change it to the one you
  want, and the account reads as verified for an address nobody proved. That is the exact
  takeover path this exists to close, so the reset lives next to the assignment.
- **Mail is a no-op without `RESEND_API_KEY`**, logging what it would have sent. This is
  load-bearing, not a convenience: signup sends mail, so a mail layer that threw or hung
  without a provider would make signup — and most of the suite — need a network and a paid
  account. `MailService` never throws at its caller either; the account exists by the time
  it runs, and a 500 would tell someone they have no account when they do.
- Sent through `fetch`, not the `resend` SDK. One HTTP POST does not need a dependency, and
  this way the whole protocol is readable in `mail.service.ts`.
- **Every send carries a 5s deadline** (`AbortSignal.timeout`). `fetch` has no default
  timeout, and signup awaits this call *after* committing the account: a provider that
  accepts the connection and then says nothing would leave someone waiting on a response
  for an account that already exists, and they would assume signup failed and try again. A
  missed deadline is logged as itself — not as "could not reach Resend" — and costs
  nothing but a resend.

Login rules that look wrong but aren't: `findByEmail` returns `null` instead of throwing
404, and both "unknown email" and "wrong password" return the **same** generic 401.
Distinguishable answers would make the route an account-enumeration oracle. For the same
reason `SignInDto` validates only "is an email / is non-empty", never the password policy.

The JWT payload carries `{ sub, email, role }`, so `request.user.role` is available to
guards without a DB read — at the cost of a role change not taking effect until the user's
current token expires.

All request bodies pass a global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`,
`transform`), so an unknown property or a bad field is a `400` before the handler runs.

## Pagination

Every list endpoint (`GET /beats`, `/collections`, `/user`) returns

```json
{ "items": [...], "meta": { "total", "page", "limit", "totalPages", "hasNext", "hasPrev" } }
```

not a bare array. Query params are `?page=` (default 1) and `?limit=` (default 20, max
100); anything invalid — `page=0`, `limit=101`, a non-number, or an undeclared param — is a
400 from the global pipe, because the query is a DTO (`PaginationQueryDto`) like any body.

- **Offset-based, deliberately.** `page`/`limit` lets the frontend jump to any page and show
  "20 of 143", at the cost of rows shifting if the data changes between requests. Keyset
  pagination avoids that but cannot jump to a page or report a total.
- **Ordering must be deterministic or pages leak rows.** Every paginated query ends with
  `id` as a tiebreaker (`updatedAt DESC, id DESC` for beats), because MySQL may return
  equal-sorting rows in any order, and then a row can appear on two pages or none.

`ClassSerializerInterceptor` still strips `@Exclude()` fields inside `items` — the entities
are nested in a plain wrapper and class-transformer recurses into it. An e2e pins that,
since it is exactly the kind of thing that breaks silently.

## Data model

`users`: `id` bigint PK auto · `email` varchar(100) unique · `role` enum
(`ADMIN`/`USER`, default `USER`) · `email_verified_at` (null) · `created_at`

**No `password_hash` on `users`.** Credentials live in `auth_identities`, one row per
provider, so an account with no password at all is representable — which is what a
Google-only user is. `@Exclude()` and `@ApiHideProperty()` moved there with the hash.

`email_verified_at` is a timestamp rather than a flag because "when" answers questions a
boolean cannot, and a boolean is one `!== null` away. Responses expose only the boolean.

`role` is **not** on `CreateUserDto` (nor on `UpdateUserDto`, which derives from it) on
purpose: signup is public, so a settable role would let anyone mint an admin, and
`forbidNonWhitelisted` turns a client-sent `role` into a 400. It comes from the column
default; promoting is out of band, via `pnpm set-role`.

`auth_identities`: `id` · `user_id` FK→users (CASCADE) · `provider` enum (`PASSWORD`) ·
`provider_user_id` varchar(255) (null for password) · `password_hash` varchar(255) (null for
every external provider) · `created_at`. Unique on `(user_id, provider)` — you cannot have
two passwords — and on `(provider, provider_user_id)`, so two users cannot claim one Google
account. The second index tolerates every password row sharing a NULL `provider_user_id`
because **MySQL counts NULLs in a unique index as distinct from each other**.

`email_verification_tokens`: `id` · `user_id` FK→users (CASCADE) · `token_hash` varchar(64)
unique · `email` varchar(100) · `expires_at` · `used_at` (null) · `created_at`. One row per
link ever mailed. `email` is the address the link was sent to, and redemption requires the
account to still have it — a token proves something about an address, not about a row.

`profiles`: `id` · `user_id` unique FK→users (CASCADE) · `username` unique varchar(30),
lowercase/digits/underscore · `display_name` · `bio` (280, null) · `avatar_url` (null) ·
timestamps. **Created in the same transaction as the user** (`UserService.create`), so every
user always has one and the frontend never handles a missing profile. The username is
derived from the email local part, sanitised, and suffixed until free.

`collections`: `id` · `user_id` FK→users (CASCADE) · `name` varchar(60) · `description`
(280, null) · timestamps. Unique on `(user_id, name)` — two users may both have "Lo-fi".

`beats`: `id` · `user_id` FK→users (CASCADE) · `collection_id` FK→collections
(**SET NULL**, so deleting a collection unfiles its beats rather than destroying work) ·
`title` varchar(100) · `data` **json** · timestamps. Composite index
`(user_id, updated_at, id)` — the library query's exact filter-then-sort shape, so MySQL
reads it backwards instead of sorting. Its `down()` recreates the single-column `user_id`
index first, because creating the composite made InnoDB drop the one the FK was using.

`data` holds Pulse's `SavedState` v2 verbatim — `{version, bpm, activeKit, tracks[]}`, from
`visual-sequencer/src/app/state/storage.service.ts`. The frontend owns that schema, so the
server stores it **opaquely**: it validates only that `version` is a positive integer and
that the payload is under 256 KB (`config/payload.ts`). The JSON body limit comes from the
same file and is deliberately higher — Express defaults to 100kb, which would make the
documented cap unreachable. **`data` must NOT be validated as a nested DTO**: the global
`whitelist` would strip every property that isn't declared.

Ownership is enforced in the services, not a guard: every collection/beat method takes the
caller's id and throws `ForbiddenException` on someone else's row.

**Settled — do not re-litigate:**

1. The entity is **`Beat`** (confirmed 2026-08-22). Pulse's glossary calls the saved unit a
   *Pattern* and lists "beat" as a term to avoid, but that entry is about **Step**, not a
   titled and owned save. If the frontend adds its own type, add "Beat" to the glossary
   rather than renaming here.
2. **Profiles are never public.** Every `/profiles/*` route requires a token, including
   `GET /profiles/:username`. Do not add `@Public()` to that controller.
3. **A beat belongs to exactly one collection** (`collection_id`, nullable while unfiled).
   No join table, no multi-collection membership.
4. **Pagination** is `{items, meta}`; the frontend is built against it.
**Development databases need one manual step for this change.** `synchronize: true` rewrites
the schema to match the entities on every boot, and `users.password_hash` is no longer on the
entity — so the first `pnpm start:dev` after pulling it would **drop that column, and the
hashes with it**, before anything copied them. The accounts survive and their passwords do
not, and the symptom is a correct password being refused with nothing in the log. So:
`pnpm backfill-identities` once, first. It runs the migration's own `up()` rather than a
second copy of the SQL, so there is one definition of the move; it is safe to run twice and
finds nothing to do on a database that was migrated properly. Production needs none of this
— `migrationsRun: true` applies the same migration at boot and records it.

**And the step is enforced, not asked for** (`config/legacy-password-column.ts`). A
documented manual step is not a safeguard when forgetting it destroys data silently, so the
boot refuses while `users.password_hash` is still there, naming the command. Making that
possible is why `TypeOrmModule.forRootAsync` has a `dataSourceFactory`
(`config/data-source-factory.ts`): Nest's default one is
`new DataSource(options).initialize()`, and `initialize()` is *where* `synchronize` rewrites
the schema, so there is nowhere to stand between connecting and the rewrite. The factory
connects with `synchronize` off, checks, and only then asks for the rewrite. Production
passes it with the column already dropped, because `migrationsRun` applies the migration
inside that same `initialize()`.

**Anything that fails after `initialize()` destroys the pool before the error leaves the
factory.** `TypeOrmModule` *retries* a failing `dataSourceFactory` — ten attempts by
default — so a throw that walked out holding an open pool would leak one per attempt, each
with its own connections, against a database the app has already refused to serve. The
destroy's own failure is swallowed: the refusal names the command that fixes the database,
and replacing it with "could not close the pool" would hide the only message worth reading.

**Both migrations are written to be resumable**, which is not optional on MySQL: DDL commits
as it goes, so a `CREATE TABLE` is not undone by a later failure whatever transaction the
runner thinks it holds. Interrupted halfway, a retry would otherwise die on `table already
exists` — and since the migration never recorded itself, every later boot dies the same way.
In `AuthIdentities` the table is created only if absent, the FK added only if absent, the
backfill skips users that already have an identity, and whether `users.password_hash` still
exists is what tells it how far the last attempt got; the expensive half — copying hashes —
is never repeated. `EmailVerification` is the same shape for a change that carries no data:
the column is added only if absent, the table is `IF NOT EXISTS`, and the FK is checked
first. Each has its own copy of the `hasColumn` helper on purpose — a migration is a record
of what was run, so it must not change meaning because something shared was edited.

5. **Credentials live in `auth_identities`**, with password as one provider among several.
   Not a nullable `password_hash` on `users`: that makes "has no password" and "row not
   written yet" the same state, and there is nowhere to put a provider's subject id.

## Config

`.env` at repo root, gitignored; `.env.example` is the committed schema. `validateEnv`
(`src/config/env.validation.ts`) checks every key at boot, so a missing or malformed one
fails startup instead of surfacing as a connection error later. **Never print or commit
`.env` values.**

Keys: `NODE_ENV` · `PORT` · `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` ·
`JWT_SECRET` (≥32) `JWT_EXPIRES_IN` · `JWT_REFRESH_SECRET` (≥32, **different**)
`JWT_REFRESH_EXPIRES_IN` · `CORS_ORIGIN` (comma-separated; `credentials: true` forbids `*`)
· optional `CLIENT_DIST`, `TRUST_PROXY`, `RESEND_API_KEY`, `MAIL_FROM`, `APP_URL`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, `APPLE_CLIENT_ID`
(the **Services ID**), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (the `.p8`
contents, not a path), `APPLE_CALLBACK_URL`.

- The `DB_` prefix exists because `@nestjs/config` does **not** override variables already
  present in the environment, so an unprefixed name could lose to the OS or CI.
- **`NODE_ENV` is required** (`development` | `test` | `production`, enum-validated). The
  CORS allowlist and the refresh cookie's `secure`/`SameSite` flags both key off it, so an
  unset value would silently accept every loopback origin *and* ship the cookie without
  `Secure`.
- CORS (`src/config/cors.ts`) allows loopback only when `NODE_ENV` is `development` or
  `test`; an unrecognised value fails closed. Origins are parsed with `new URL()` rather
  than pattern-matched, so `localhost.evil.com` does not pass.
- Env values are always strings: use `Number(config.get('DB_PORT'))`, since
  `config.get<number>()` is an assertion, not a conversion.
- **`synchronize` in development, migrations in production.** `synchronize: true` rewrites
  the schema to match the entities on every boot — fine on a throwaway dev database, data
  loss on a real one, because a renamed property drops the column and its rows. So it is
  `NODE_ENV !== 'production'`, and production gets `migrationsRun: true`: pending migrations
  apply at boot, so the app can never serve against an older schema. Safe for one instance.
- Generating a migration diffs the entities against a **live** database, and returns "No
  changes" if it already matches — generate against an empty one:
  `DB_NAME=scratch pnpm typeorm migration:generate src/migrations/Foo`. The CLI reads
  `config/data-source.ts`, which takes the same `.env`, so the two cannot disagree.
- Because development uses `synchronize`, the dev database's `migrations` table stays empty.
  Expected, not a problem.
- **`MAIL_FROM` and `APP_URL` are only *conditionally* optional** — `@ValidateIf` makes both
  required the moment `RESEND_API_KEY` is set. Mail with no `From` is refused by the
  provider and a link with no origin is unclickable, and both of those are things to learn
  at boot rather than from the first person who cannot confirm their address.
- `APP_URL` is deliberately not taken from `CORS_ORIGIN`'s first entry. That list is about
  who may *call* the API; adding an origin to it should not silently change where a mailed
  link points.
- The three `GOOGLE_*` keys are all-or-none, same `@ValidateIf` trick, and `APP_URL` becomes
  required once they are set. **`GOOGLE_CALLBACK_URL` is explicit rather than derived from
  `APP_URL`**: it is on the API and `APP_URL` is on the client, which are one origin in
  production and two in development — deriving it would work in exactly one environment.
  It must also match an authorised redirect URI in the Google console character for
  character, or Google answers `redirect_uri_mismatch`.
- The five `APPLE_*` keys work the same way, keyed on `APPLE_CLIENT_ID`; Apple requires an
  HTTPS callback and refuses localhost.

## Errors

**Every error has one shape** (`common/filters/all-exceptions.filter.ts`):

```json
{ "statusCode": 409, "message": "...", "error": "Conflict",
  "path": "/api/v1/auth/signup", "timestamp": "2026-11-19T..." }
```

- `message` is passed through untouched, **including the array `ValidationPipe` produces** —
  the frontend reads it to explain a 400, so tidying it into one string would blank those
  messages.
- Anything that is not an `HttpException` is a bug rather than a refusal: it becomes a flat
  500 saying nothing, while the real error and its stack go to the log. A `QueryFailedError`
  carries the SQL, the column names and the parameters, and none of that belongs in a
  response.
- 4xx is not logged; it is the client being told no.
- **An error that already carries an HTTP status keeps it.** Express middleware throws plain
  errors with a status attached — body-parser's `PayloadTooLargeError` is a 413 — and
  flattening those to 500 loses the right answer and reports our bug where the caller simply
  sent too much. A 4xx also keeps its message; a 5xx still says nothing.

Throw Nest HTTP exceptions (`ConflictException`, `NotFoundException`) rather than returning
strings.

## Conventions

- One folder per feature under `src/<feature>/` with `.module.ts`, `.controller.ts`,
  `.service.ts`, `dto/`, `entities/`.
- Controllers stay thin — all logic in services. Services are `@Injectable()`, injected via
  constructor.
- DTO filenames are kebab-case (`create-user.dto.ts`), matching the Nest CLI default.
- Update DTOs are derived, never duplicated: `PartialType(CreateXDto)` copies the fields
  *and* their validation metadata as optional — imported from `@nestjs/swagger`, so the
  `@ApiProperty` metadata comes across too. See the OpenAPI section.
- Imports inside `src/` are **relative** (`../auth/enums/roles.enum`), never `src/`-prefixed.
  `tsconfig`'s `baseUrl: "./"` makes `from 'src/...'` compile, but Jest resolves modules
  itself (`rootDir: src`, no mapper) and fails the suite with "Cannot find module".

## State of the project

Phases 0–5 of `LEARNING-PLAN.md` are done: CRUD, validation, validated env, real tests, and
auth — signup/signin/signout with rotating refresh tokens, revocation and reuse detection.
Profiles, collections and beats are in with ownership checks throughout. Every route is
versioned under `/api/v1`, and signup confirms the address by mail.
**Current totals: `pnpm test` 237 unit, `pnpm test:e2e` 67 e2e.** Neither suite needs a live
MySQL.

The frontend is a live consumer: Pulse saves a beat with `POST /beats` and updates it with
`PATCH /beats/:id`, so changing a `/beats` shape breaks a running client.

Deployed to a Hostinger VPS as Traefik + app + MySQL under Compose, with nightly verified
database backups. `DEPLOY.md` is the runbook. Deliberately **one app replica** —
`migrationsRun` at boot and in-memory rate-limit
counters both assume a single instance.

Not done: Apple sign-in is built but never run against Apple — blocked on a paid Apple
Developer account (#29).

**CI** (`.github/workflows/ci.yml`) runs on every PR and every push to `main`: install,
`lint:check`, `typecheck`, both suites, `build`. No MySQL, no `.env`. It must stay
`lint:check`, not `lint` — `--fix` would rewrite violations in the runner and go green on
unformatted code.

**Deploys are automated** (`.github/workflows/deploy.yml`). A merge to `main` whose CI went
green builds the image, pushes it to `ghcr.io/adisabag5/sequencer-server` tagged both `prod`
and the commit SHA, and then waits: the `deploy` job targets the `production` GitHub
Environment, which has a required reviewer. On approval it SSHes in, resets the checkout to
that SHA, pins the image **by digest**, `docker compose pull && up -d`, checks that the
container really is running that digest, and polls `/api/health` — failing the job if the
server never answers. The box builds nothing.

- It is a **separate workflow on `workflow_run`**, not a job in `ci.yml`, so an approval
  that takes a day does not hold a CI run open.
- In a `workflow_run` context **`github.sha` is the default branch's tip**, not the commit
  that triggered CI. The image tag comes from `github.event.workflow_run.head_sha`; the
  wrong one mislabels the image the moment two merges land together.
- The approval gate exists because `migrationsRun: true` makes every deploy an unattended
  schema change, and `prod` moving is what a rollback has to undo — hence the SHA tag, and
  `image: ${APP_IMAGE:-…:prod}` in Compose so a whole reference can be pinned.
- **It deploys the digest, not the `prod` tag.** A tag is a mutable pointer, so `prod` can
  move between the approval and the pull — two deploys approved out of order is enough —
  and the box would start an image nobody approved while the run reports the commit it
  meant to ship. The digest comes from `docker/build-push-action`'s own `digest` output,
  the deploy refuses to run without one, and after `up -d` it inspects the container's
  repository digests and fails if ours is not among them.
- **It refuses to go backwards.** `workflow_run` fires whenever a CI run finishes and runs
  finish out of order, so a slow run on an older commit can land after a newer one is live
  — and roll production back, migrations and all. The box keeps the live commit in
  `.deployed-revision`, and a candidate that is an ancestor of it fails. The comparison is
  made on the box while holding `flock` on `.deploy.lock`, because anywhere earlier the
  answer is stale by the time it is used, and the workflow's concurrency group knows
  nothing about a deploy run by hand.
- Watchtower was considered and **not** taken: unattended restarts, therefore unattended
  migrations, with no record of what changed.

## How work arrives

Issues are the task queue. **Adi decides what the tasks are** — don't file issues from your
own reading of what could be done. Noticing something worth doing is worth a sentence; it is
not a licence to add it to the queue.

```
Adi opens an issue  →  branch <type>/<issue-number>-<slug>  →  PR with "Closes #<n>"
```

- Labels that mean something: `ready` (specified, pick it up), `needs-spec` (not workable
  yet), `blocked` (waiting on Adi). No status labels — open/closed already says that.
- `main` is protected: a PR is required and CI (`check`) must pass. Review threads must be
  resolved before merge. No approval is required, because GitHub forbids approving your own
  PR and Adi is the only human here.
- **Never merge a PR.** Opening it and getting CI green is where the work stops.
- Done means: both suites pass, `lint:check` and `typecheck` pass, the issue's acceptance
  checks are each demonstrably met, this file is updated if the structure changed, and the
  PR says what was actually run rather than "tested locally".
- Only work that ends in a PR belongs in the queue. Ops chores — checking something in
  production, a restore drill, an uptime monitor — are Adi's, and live in the handbook.

## Working agreement

- Explain Nest concepts briefly when introducing them — this is a learning repo.
- Prefer small, incremental changes over large rewrites.
- When the project structure changes (new module, new route, entity, or env key), update
  this file.
