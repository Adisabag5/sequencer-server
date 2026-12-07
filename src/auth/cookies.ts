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
