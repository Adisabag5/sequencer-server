import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import {
  callbackRefreshCookiePath,
  LEGACY_COOKIE_PATH,
  OAUTH_REFRESH_PATH_COOKIE,
  rememberRefreshCookiePath,
  REFRESH_COOKIE,
  sendCallbackRefreshCookie,
  VERSIONED_COOKIE_PATH,
} from './cookies';
import { API_PREFIX } from '../config/api-prefix';

const config = (nodeEnv = 'test') =>
  ({
    get: (key: string) => (key === 'NODE_ENV' ? nodeEnv : undefined),
  }) as unknown as ConfigService;

const request = (
  originalUrl: string,
  cookies: Record<string, string> = {},
): Request => ({ originalUrl, cookies }) as unknown as Request;

/**
 * The two writes under test, held separately from the Response they are
 * attached to: asserting on `res.cookie` would be asserting on a method pulled
 * off its object.
 */
const response = () => {
  const cookie = jest.fn();
  const clearCookie = jest.fn();

  return {
    res: { cookie, clearCookie } as unknown as Response,
    cookie,
    clearCookie,
  };
};

/**
 * The refresh cookie's Path, for the one route where it cannot be read off the
 * request: an OAuth callback, whose own path comes from `GOOGLE_CALLBACK_URL`
 * in Google's console and says nothing about which API base the client calls.
 */
describe('the OAuth refresh-path breadcrumb', () => {
  describe('rememberRefreshCookiePath', () => {
    it('records the base the client started the sign-in on', () => {
      const { res, cookie } = response();

      rememberRefreshCookiePath(
        request(`/${API_PREFIX}/auth/google`),
        res,
        config(),
      );

      expect(cookie).toHaveBeenCalledWith(
        OAUTH_REFRESH_PATH_COOKIE,
        LEGACY_COOKIE_PATH,
        expect.objectContaining({ httpOnly: true, path: `/${API_PREFIX}` }),
      );
    });

    it('records the versioned base when that is what was called', () => {
      const { res, cookie } = response();

      rememberRefreshCookiePath(
        request(`/${API_PREFIX}/v1/auth/google`),
        res,
        config(),
      );

      expect(cookie).toHaveBeenCalledWith(
        OAUTH_REFRESH_PATH_COOKIE,
        VERSIONED_COOKIE_PATH,
        expect.anything(),
      );
    });

    it('is Secure only in production, like the refresh cookie itself', () => {
      const { res, cookie } = response();

      rememberRefreshCookiePath(
        request(`/${API_PREFIX}/auth/google`),
        res,
        config('production'),
      );

      expect(cookie).toHaveBeenCalledWith(
        OAUTH_REFRESH_PATH_COOKIE,
        expect.anything(),
        expect.objectContaining({ secure: true }),
      );
    });
  });

  describe('callbackRefreshCookiePath', () => {
    /**
     * The regression this whole mechanism exists for: a callback registered
     * under /api/v1 issuing a cookie the deployed client — which refreshes at
     * /api/auth/refresh — is never sent, so a sign-in that worked reads as a
     * dead session on the very next page load.
     */
    it('follows the sign-in, not the callback it came back to', () => {
      const path = callbackRefreshCookiePath(
        request(`/${API_PREFIX}/v1/auth/google/callback?code=x`, {
          [OAUTH_REFRESH_PATH_COOKIE]: LEGACY_COOKIE_PATH,
        }),
      );

      expect(path).toBe(LEGACY_COOKIE_PATH);
    });

    it('falls back to the callback s own path when nothing was recorded', () => {
      const path = callbackRefreshCookiePath(
        request(`/${API_PREFIX}/v1/auth/google/callback?code=x`),
      );

      expect(path).toBe(VERSIONED_COOKIE_PATH);
    });

    it('ignores a value that is not one of the two real paths', () => {
      // The value arrives in a cookie, and a Path taken from whatever a client
      // chose to send is a cookie written wherever that client liked.
      const path = callbackRefreshCookiePath(
        request(`/${API_PREFIX}/v1/auth/google/callback`, {
          [OAUTH_REFRESH_PATH_COOKIE]: '/',
        }),
      );

      expect(path).toBe(VERSIONED_COOKIE_PATH);
    });
  });

  describe('sendCallbackRefreshCookie', () => {
    const session = {
      refresh_token: 'token',
      refresh_expires_at: new Date(Date.now() + 60_000),
    };

    it('scopes the refresh cookie to the recorded base', () => {
      const { res, cookie } = response();

      sendCallbackRefreshCookie(
        request(`/${API_PREFIX}/v1/auth/google/callback`, {
          [OAUTH_REFRESH_PATH_COOKIE]: LEGACY_COOKIE_PATH,
        }),
        res,
        config(),
        session,
      );

      expect(cookie).toHaveBeenCalledWith(
        REFRESH_COOKIE,
        'token',
        expect.objectContaining({ path: LEGACY_COOKIE_PATH, httpOnly: true }),
      );
    });

    it('clears the breadcrumb, so the next sign-in decides for itself', () => {
      const { res, clearCookie } = response();

      sendCallbackRefreshCookie(
        request(`/${API_PREFIX}/v1/auth/google/callback`, {
          [OAUTH_REFRESH_PATH_COOKIE]: LEGACY_COOKIE_PATH,
        }),
        res,
        config(),
        session,
      );

      expect(clearCookie).toHaveBeenCalledWith(
        OAUTH_REFRESH_PATH_COOKIE,
        expect.objectContaining({ path: `/${API_PREFIX}` }),
      );
    });
  });
});
