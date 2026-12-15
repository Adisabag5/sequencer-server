import { ConfigService } from '@nestjs/config';
import { CookieOptions, Request, Response } from 'express';
import { NodeEnv } from '../config/env.validation';
import { API_PREFIX, API_VERSIONED_PREFIX } from '../config/api-prefix';

export const REFRESH_COOKIE = 'refresh_token';

/**
 * The cookie is scoped to the auth routes, so ordinary API calls never carry
 * it. Which auth routes, though, is not one answer: versioning left every
 * route answering on BOTH `/api/v1/auth/*` and its unversioned alias
 * `/api/auth/*`, and a cookie's Path is matched by prefix against the request
 * path with no notion of aliases.
 *
 * So a cookie issued at `/api/v1/auth` is sent on nothing a client calling the
 * legacy paths ever requests — meaning the deployed Pulse, which calls
 * `/api/auth/refresh`, would get a refresh with no cookie and read it as a
 * dead session. The alias exists precisely so that client keeps working, and
 * pinning the cookie to one path quietly broke the half of it that matters.
 *
 * Hence: the path follows the request. Sign in through `/api/v1/auth/signin`
 * and the cookie is scoped to `/api/v1/auth`; sign in through the alias and it
 * is scoped to `/api/auth`. Either way it reaches exactly the routes that
 * client calls, and no others. Widening it to `/api` instead would ship the
 * refresh token on every API request, which is the one thing the narrow Path
 * exists to prevent.
 */
export const VERSIONED_COOKIE_PATH = `/${API_VERSIONED_PREFIX}/auth`;
export const LEGACY_COOKIE_PATH = `/${API_PREFIX}/auth`;

/** Every path the refresh cookie is ever issued at. Sign-out clears them all. */
export const REFRESH_COOKIE_PATHS = [
  VERSIONED_COOKIE_PATH,
  LEGACY_COOKIE_PATH,
] as const;

/**
 * The cookie path for the request being answered.
 *
 * `originalUrl` rather than `req.path`: by the time a controller runs, Nest has
 * stripped the global prefix and the version from the route, so `req.path` on
 * both aliases looks the same and cannot tell them apart.
 */
export function refreshCookiePath(req: Request): string {
  return req.originalUrl.startsWith(`/${API_VERSIONED_PREFIX}/`)
    ? VERSIONED_COOKIE_PATH
    : LEGACY_COOKIE_PATH;
}

/**
 * Carries the client's API base across an OAuth round trip.
 *
 * **Why the callback cannot use `refreshCookiePath` on its own.** For a
 * password sign-in the request path *is* the client's choice, so reading it
 * answers the question. An OAuth callback is different: its path comes from
 * `GOOGLE_CALLBACK_URL`, which is server configuration registered in Google's
 * console, and it says nothing at all about which base the client calls. With
 * the callback on `/api/v1/auth/google/callback` the cookie would be scoped to
 * `/api/v1/auth` — and the deployed Pulse, which refreshes at
 * `/api/auth/refresh`, would be sent no cookie at all. It would land on its
 * own page after a successful Google sign-in and read a cookie-less refresh as
 * a dead session, which is precisely the failure the alias exists to prevent.
 *
 * So the base is taken from the request that *started* the sign-in — the
 * client's own navigation to `/api/auth/google` or `/api/v1/auth/google` — and
 * carried to the callback in a cookie. That leaves the callback URL and the
 * client's base free to differ, which they must be: one is pinned in Google's
 * console and the other changes when Pulse is redeployed.
 */
export const OAUTH_REFRESH_PATH_COOKIE = 'oauth_refresh_path';

/** As long as a half-finished sign-in may sit, matching the state cookie. */
const OAUTH_REFRESH_PATH_TTL_MS = 10 * 60 * 1000;

/**
 * Scoped to the whole API, unlike the refresh cookie.
 *
 * The narrow `Path` on the refresh cookie is there because it is a credential.
 * This one is a choice between two literal strings, so riding along on API
 * requests for ten minutes costs nothing — and it has to be readable on the
 * callback, whose path is configuration this code does not know.
 */
function oauthRefreshPathCookieOptions(config: ConfigService): CookieOptions {
  return {
    httpOnly: true,
    secure: config.get<string>('NODE_ENV') === NodeEnv.Production,
    sameSite: 'lax',
    path: `/${API_PREFIX}`,
  };
}

/**
 * Called on the request that starts an OAuth sign-in.
 *
 * `crossSitePost` is for a provider that form-POSTs its callback from its own
 * origin — Apple. A Lax cookie is not sent on a cross-site POST, so the note
 * would never reach the callback and the refresh cookie would fall back to the
 * callback's own path. SameSite=None needs Secure, and such a provider will not
 * register a non-HTTPS callback anyway, so both are unconditional there.
 */
export function rememberRefreshCookiePath(
  req: Request,
  res: Response,
  config: ConfigService,
  { crossSitePost = false }: { crossSitePost?: boolean } = {},
): void {
  res.cookie(OAUTH_REFRESH_PATH_COOKIE, refreshCookiePath(req), {
    ...oauthRefreshPathCookieOptions(config),
    ...(crossSitePost ? { sameSite: 'none' as const, secure: true } : {}),
    maxAge: OAUTH_REFRESH_PATH_TTL_MS,
  });
}

/**
 * The refresh cookie's path for an OAuth callback.
 *
 * Validated against the closed set rather than trusted: the value arrives from
 * a cookie, and a `Path` taken from whatever a client chose to send is a
 * cookie written wherever that client liked. Anything unrecognised — a stale
 * cookie, a sign-in that outlived the ten minutes, a hand-made request — falls
 * back to the callback's own path, which is the old behaviour and no worse.
 */
export function callbackRefreshCookiePath(req: Request): string {
  const cookies = req.cookies as Record<string, string> | undefined;
  const remembered = cookies?.[OAUTH_REFRESH_PATH_COOKIE];

  return (
    REFRESH_COOKIE_PATHS.find((path) => path === remembered) ??
    refreshCookiePath(req)
  );
}

export function refreshCookieOptions(
  config: ConfigService,
  path: string,
  expiresAt?: Date,
): CookieOptions {
  const isProduction = config.get<string>('NODE_ENV') === NodeEnv.Production;

  return {
    httpOnly: true,
    secure: isProduction,
    // Lax, not None: the app and the API are served from one origin, so the
    // cookie is never sent cross-site and does not need the weaker setting.
    // SameSite=None exists for a frontend on a different domain — restore it,
    // together with that origin in CORS_ORIGIN, only if the two are split.
    sameSite: 'lax',
    path,
    ...(expiresAt ? { maxAge: expiresAt.getTime() - Date.now() } : {}),
  };
}

export function readRefreshCookie(req: Request): string | null {
  const cookies = req.cookies as Record<string, string> | undefined;

  return cookies?.[REFRESH_COOKIE] ?? null;
}

/**
 * Sets the refresh cookie for a session that has just started.
 *
 * Shared by every route that starts one — password signup/signin, refresh, and
 * now the Google callback — so there is one place that decides how the cookie
 * is written. Returns nothing: what the body should contain differs between a
 * JSON route and a redirect, and only the cookie is common.
 */
export function sendRefreshCookie(
  req: Request,
  res: Response,
  config: ConfigService,
  session: { refresh_token: string; refresh_expires_at: Date },
): void {
  res.cookie(
    REFRESH_COOKIE,
    session.refresh_token,
    // The request decides the path: see the note above. Every caller has one,
    // so there is no sensible default to fall back on here.
    refreshCookieOptions(
      config,
      refreshCookiePath(req),
      session.refresh_expires_at,
    ),
  );
}

/**
 * The same, for an OAuth callback, where the path comes from the sign-in that
 * started rather than from this request — see OAUTH_REFRESH_PATH_COOKIE.
 *
 * The breadcrumb is cleared whatever happens next: it has served its purpose
 * by here, and leaving it set would hand the *next* sign-in a base chosen by
 * the last one.
 */
export function sendCallbackRefreshCookie(
  req: Request,
  res: Response,
  config: ConfigService,
  session: { refresh_token: string; refresh_expires_at: Date },
): void {
  const path = callbackRefreshCookiePath(req);

  forgetRefreshCookiePath(res, config);

  res.cookie(
    REFRESH_COOKIE,
    session.refresh_token,
    refreshCookieOptions(config, path, session.refresh_expires_at),
  );
}

/**
 * Clears the OAuth breadcrumb. Called on every way out of a callback, refused
 * ones included: a sign-in that failed has used it up exactly as much as one
 * that worked.
 */
export function forgetRefreshCookiePath(
  res: Response,
  config: ConfigService,
): void {
  res.clearCookie(
    OAUTH_REFRESH_PATH_COOKIE,
    oauthRefreshPathCookieOptions(config),
  );
}
