import { ConfigService } from '@nestjs/config';
import { CookieOptions, Request, Response } from 'express';
import { NodeEnv } from '../config/env.validation';
import { API_VERSIONED_PREFIX } from '../config/api-prefix';

export const REFRESH_COOKIE = 'refresh_token';

/**
 * Scoped to the auth routes, so ordinary API calls never carry the cookie.
 *
 * Versioned, because the auth routes are: a cookie left at `/api/auth` would be
 * sent on nothing the app actually calls. The cost of moving it is that every
 * session alive at deploy time stops refreshing and signs out once — which is
 * the honest price of the path changing, and cheaper than widening the scope to
 * `/api` and shipping the cookie on every request.
 */
const COOKIE_PATH = `/${API_VERSIONED_PREFIX}/auth`;

export function refreshCookieOptions(
  config: ConfigService,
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
    path: COOKIE_PATH,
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
  res: Response,
  config: ConfigService,
  session: { refresh_token: string; refresh_expires_at: Date },
): void {
  res.cookie(
    REFRESH_COOKIE,
    session.refresh_token,
    refreshCookieOptions(config, session.refresh_expires_at),
  );
}
