import { randomBytes, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

/** How long a half-finished sign-in may sit before its state expires. */
const STATE_TTL_MS = 10 * 60 * 1000;

const STATE_BYTES = 32;

export interface CookieStateStoreOptions {
  /** Distinguishes one provider's cookie from another's. */
  provider: string;
  /**
   * `lax` for a provider that redirects back with a GET. `none` for one that
   * **form-POSTs** the callback from its own origin — Apple — because a Lax
   * cookie is not sent on a cross-site POST at all, which would fail every
   * sign-in rather than secure it.
   */
  sameSite: 'lax' | 'none';
  /** The callback's own path, so the cookie rides on nothing else. */
  path: string;
  secure: boolean;
}

/**
 * The OAuth `state` parameter, kept in an httpOnly cookie.
 *
 * **What it is for.** Without it the callback accepts any authorization code
 * anybody presents, so an attacker can complete *their* sign-in in a victim's
 * browser — send them a crafted callback URL and the victim lands in the
 * attacker's account, where anything they then save is the attacker's to read.
 * That is login CSRF, and the defence is proving the callback belongs to a
 * sign-in that *this browser* started.
 *
 * **Why a cookie.** passport-oauth2's own state store keeps the value in
 * `req.session`, and this app has no session middleware on purpose: sessions
 * are the thing the JWT-and-refresh-cookie design exists to avoid. A cookie
 * scoped to the callback path, single-use, is the same guarantee without a
 * session store — and the `store` option exists precisely so the mechanism can
 * be replaced.
 *
 * **The method arities are load-bearing.** passport-oauth2 dispatches on
 * `store.length` and `verify.length` to decide what to pass — three means
 * `(req, meta, cb)`, four means `(req, state, meta, cb)` — so neither
 * implementation signature may gain or lose a parameter without checking that
 * dispatch, whatever the overloads above it say. Both forms are handled at
 * runtime anyway, since the callback's position is the only thing that differs.
 */
export class CookieStateStore {
  private readonly cookieName: string;

  constructor(private readonly options: CookieStateStoreOptions) {
    this.cookieName = `oauth_state_${options.provider}`;
  }

  store(req: Request, callback: StoreCallback): void;
  store(req: Request, meta: unknown, callback: StoreCallback): void;
  store(
    req: Request,
    metaOrCallback: unknown,
    maybeCallback?: StoreCallback,
  ): void {
    const callback = pick(metaOrCallback, maybeCallback);
    const state = randomBytes(STATE_BYTES).toString('base64url');

    // req.res rather than a passed response: passport hands the store only the
    // request, and Express puts the pair on each other.
    req.res?.cookie(this.cookieName, state, {
      httpOnly: true,
      secure: this.options.secure,
      sameSite: this.options.sameSite,
      path: this.options.path,
      maxAge: STATE_TTL_MS,
    });

    callback(null, state);
  }

  verify(req: Request, provided: string, callback: VerifyCallback): void;
  verify(
    req: Request,
    provided: string,
    meta: unknown,
    callback: VerifyCallback,
  ): void;
  verify(
    req: Request,
    provided: string,
    metaOrCallback: unknown,
    maybeCallback?: VerifyCallback,
  ): void {
    const callback = pick(metaOrCallback, maybeCallback);
    const cookies = req.cookies as Record<string, string> | undefined;
    const expected = cookies?.[this.cookieName];

    // Single-use, whatever the outcome: a state that has been presented once
    // must not authenticate a second callback, and clearing it on failure
    // costs nothing but one retry of a sign-in that just failed anyway.
    req.res?.clearCookie(this.cookieName, {
      httpOnly: true,
      secure: this.options.secure,
      sameSite: this.options.sameSite,
      path: this.options.path,
    });

    // `provided` is whatever the callback carried, typed or not: a form body
    // parsed with nested-object support turns `state[a]=1` into an object, and
    // Buffer.from() on that throws — a 500 for a request that is simply wrong.
    if (
      !expected ||
      typeof provided !== 'string' ||
      provided.length === 0 ||
      !equal(expected, provided)
    ) {
      // No detail. Which half was missing is not useful to a caller and is
      // useful to someone probing.
      callback(null, false, {
        message: 'Invalid authorization request state.',
      });

      return;
    }

    callback(null, true, undefined);
  }
}

type StoreCallback = (err: Error | null, state?: unknown) => void;
type VerifyCallback = (err: Error | null, ok: boolean, info?: unknown) => void;

/** The callback is either the last argument or the one before it. */
function pick<T>(metaOrCallback: unknown, maybeCallback?: T): T {
  return typeof metaOrCallback === 'function'
    ? (metaOrCallback as T)
    : maybeCallback!;
}

/**
 * Constant-time, and length-safe: timingSafeEqual throws on a length mismatch,
 * which would be an exception instead of a refusal.
 */
function equal(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && timingSafeEqual(left, right);
}
