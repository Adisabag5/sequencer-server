import type { Request } from 'express';
import { CookieStateStore } from './oauth-state.store';

type CookieCall = [string, string, Record<string, unknown>];
type VerifyCall = [Error | null, boolean, { message: string }?];

describe('CookieStateStore', () => {
  let res: { cookie: jest.Mock; clearCookie: jest.Mock };

  const store = (sameSite: 'lax' | 'none' = 'lax') =>
    new CookieStateStore({
      provider: 'google',
      sameSite,
      path: '/api/v1/auth/google/callback',
      secure: false,
    });

  const request = (cookies: Record<string, string> = {}) =>
    ({ cookies, res }) as unknown as Request;

  /** What was handed to res.cookie(): [name, value, options]. */
  const cookieCall = (): CookieCall => res.cookie.mock.calls[0] as CookieCall;

  beforeEach(() => {
    res = { cookie: jest.fn(), clearCookie: jest.fn() };
  });

  /**
   * passport-oauth2 decides what to pass by reading these, so one extra or
   * missing parameter silently changes which arguments arrive — `state` and
   * `meta` would swap places, and every callback would be refused. Both forms
   * are handled below, but the dispatch has to land on the ones with `meta`.
   */
  it('keeps the arities passport dispatches on', () => {
    const subject = store();

    /* eslint-disable @typescript-eslint/unbound-method --
       the function's arity *is* the subject here; neither is called. */
    expect(subject.store).toHaveLength(3);
    expect(subject.verify).toHaveLength(4);
    /* eslint-enable @typescript-eslint/unbound-method */
  });

  describe('store', () => {
    it('sets an httpOnly cookie and hands passport the same value', () => {
      const done = jest.fn();

      store().store(request(), {}, done);

      const [name, value, options] = cookieCall();
      expect(name).toBe('oauth_state_google');
      expect(options.httpOnly).toBe(true);
      expect(options.path).toBe('/api/v1/auth/google/callback');
      // What goes to Google in ?state= is what is in the cookie; that pairing
      // is the whole mechanism.
      expect(done).toHaveBeenCalledWith(null, value);
    });

    it('issues a different state every time', () => {
      const subject = store();
      const states: string[] = [];
      const collect = (_: unknown, state?: unknown) =>
        states.push(state as string);

      subject.store(request(), {}, collect);
      subject.store(request(), {}, collect);

      expect(states[0]).not.toBe(states[1]);
      expect(states[0].length).toBeGreaterThan(20);
    });

    it('uses SameSite=None for a provider that form-POSTs the callback', () => {
      // Apple. A Lax cookie is not sent on a cross-site POST at all, so this
      // is not a weakening — it is the difference between working and not.
      store('none').store(request(), {}, jest.fn());

      expect(cookieCall()[2].sameSite).toBe('none');
    });

    it('also accepts the three-argument form passport may call', () => {
      const done = jest.fn();

      store().store(request(), done);

      expect(done).toHaveBeenCalledWith(null, expect.any(String));
    });
  });

  describe('verify', () => {
    const verified = () => {
      const done = jest.fn();
      return {
        done,
        call: (): VerifyCall => done.mock.calls[0] as VerifyCall,
        ok: () => (done.mock.calls[0] as VerifyCall)[1],
      };
    };

    it('accepts a callback whose state matches this browser s cookie', () => {
      const { done, ok } = verified();

      store().verify(request({ oauth_state_google: 'abc' }), 'abc', {}, done);

      expect(ok()).toBe(true);
    });

    it('refuses a state that does not match', () => {
      // Login CSRF: without this, a crafted callback URL completes the
      // ATTACKER's sign-in in the victim's browser, and the victim is then
      // working inside the attacker's account.
      const { done, ok } = verified();

      store().verify(request({ oauth_state_google: 'abc' }), 'xyz', {}, done);

      expect(ok()).toBe(false);
    });

    it('refuses a callback with no cookie at all', () => {
      const { done, ok } = verified();

      store().verify(request(), 'abc', {}, done);

      expect(ok()).toBe(false);
    });

    it('refuses a callback with no state parameter', () => {
      const { done, ok } = verified();

      store().verify(request({ oauth_state_google: 'abc' }), '', {}, done);

      expect(ok()).toBe(false);
    });

    it('refuses a state that is not a string, rather than throwing', () => {
      // A form body parsed with nested-object support turns `state[a]=1` into
      // an object. Buffer.from() throws on that, which would be a 500 for a
      // request that is merely malformed.
      const { done, ok } = verified();
      const notAString = { a: '1' } as unknown as string;

      expect(() =>
        store().verify(
          request({ oauth_state_google: 'abc' }),
          notAString,
          {},
          done,
        ),
      ).not.toThrow();
      expect(ok()).toBe(false);
    });

    it('says nothing about which half was wrong', () => {
      const { done, call } = verified();

      store().verify(request(), 'abc', {}, done);

      expect(call()[2]).toEqual({
        message: 'Invalid authorization request state.',
      });
    });

    it('burns the cookie on success, so one state is one sign-in', () => {
      store().verify(
        request({ oauth_state_google: 'abc' }),
        'abc',
        {},
        jest.fn(),
      );

      expect(res.clearCookie).toHaveBeenCalledWith(
        'oauth_state_google',
        expect.objectContaining({ path: '/api/v1/auth/google/callback' }),
      );
    });

    it('burns it on failure too', () => {
      store().verify(
        request({ oauth_state_google: 'abc' }),
        'xyz',
        {},
        jest.fn(),
      );

      expect(res.clearCookie).toHaveBeenCalled();
    });

    it('also accepts the three-argument form', () => {
      const { done, ok } = verified();

      store().verify(request({ oauth_state_google: 'abc' }), 'abc', done);

      expect(ok()).toBe(true);
    });
  });
});
