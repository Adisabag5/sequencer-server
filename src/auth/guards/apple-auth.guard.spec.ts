import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { generateKeyPairSync } from 'crypto';
import { AppleAuthGuard } from './apple-auth.guard';
import { AppleStrategy } from '../strategies/apple.strategy';
import {
  ExternalSignInError,
  ExternalSignInRefused,
} from '../external-sign-in-error';

const newGuard = () =>
  new AppleAuthGuard({ get: () => undefined } as unknown as ConfigService);

/**
 * passport-apple's `authenticate` runs `JSON.parse(req.body.user)` with no
 * try/catch, on a form value anyone can post to a public callback. Unguarded
 * that is a SyntaxError thrown out of the guard: a 500 and a logged stack for a
 * request that is merely malformed, which is backwards — a 4xx is the client
 * being told no, a 5xx is our bug.
 */
describe('AppleAuthGuard', () => {
  const contextWith = (body: unknown) => {
    // A callback, so the start-only path-cookie note stays out of these.
    const req = { body, originalUrl: '/api/v1/auth/apple/callback' };

    return {
      req,
      context: {
        switchToHttp: () => ({ getRequest: () => req }),
      } as ExecutionContext,
    };
  };

  /** Runs only the sanitising half; passport itself is not under test. */
  const sanitise = (body: unknown) => {
    const { req, context } = contextWith(body);
    const guard = newGuard();

    jest
      .spyOn(
        Object.getPrototypeOf(AppleAuthGuard.prototype) as {
          canActivate: () => boolean;
        },
        'canActivate',
      )
      .mockReturnValue(true);

    void guard.canActivate(context);

    return req.body as { user?: unknown };
  };

  afterEach(() => jest.restoreAllMocks());

  it('drops a user field that is not parseable JSON', () => {
    expect(sanitise({ user: '{not json', code: 'abc' })).toEqual({
      code: 'abc',
    });
  });

  it('drops a user field that parses to something other than an object', () => {
    // `JSON.parse('7')` succeeds, and passport would assign a number where the
    // strategy reads `.name` off it.
    expect(sanitise({ user: '7' })).toEqual({});
  });

  it('drops an empty user field', () => {
    expect(sanitise({ user: '' })).toEqual({});
  });

  it('keeps a well-formed one, which is the whole point of the field', () => {
    const user = JSON.stringify({ name: { firstName: 'Adi' } });

    expect(sanitise({ user })).toEqual({ user });
  });

  it('leaves a body with no user field alone', () => {
    expect(sanitise({ code: 'abc', state: 'xyz' })).toEqual({
      code: 'abc',
      state: 'xyz',
    });
  });

  it('copes with no body at all', () => {
    expect(() => sanitise(undefined)).not.toThrow();
  });
});

/**
 * The real guard, the real AppleStrategy, the real passport — only Apple's
 * network is absent, and nothing here reaches it.
 *
 * When someone cancels on Apple's screen, Apple form-POSTs
 * `error=user_cancelled_authorize` to the callback. passport-oauth2 reads
 * `error` from `req.query` only, and passport-apple's copy of the body into it
 * is a no-op under Express 5, where `query` is a getter. Unhandled, passport
 * sees neither an error nor a code and starts a fresh authorization: the person
 * who just said no is sent straight back to Apple.
 */
describe('AppleAuthGuard with the real strategy', () => {
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  const ENV: Record<string, string> = {
    APPLE_CLIENT_ID: 'com.example.pulse.web',
    APPLE_TEAM_ID: 'ABCDE12345',
    APPLE_KEY_ID: 'ABCD123456',
    APPLE_PRIVATE_KEY: privateKey,
    APPLE_CALLBACK_URL: 'https://pulse.example.com/api/v1/auth/apple/callback',
  };

  beforeAll(async () => {
    // Constructing the strategy is what registers 'apple' with passport.
    await Test.createTestingModule({
      imports: [JwtModule.register({})],
      providers: [
        AppleStrategy,
        { provide: ConfigService, useValue: { get: (k: string) => ENV[k] } },
      ],
    }).compile();
  });

  /** A POST to the callback, with `query` read-only the way Express 5 has it. */
  const callbackPost = (body: Record<string, string>) => {
    const res = {
      statusCode: 200,
      setHeader: jest.fn(),
      end: jest.fn(),
      cookie: jest.fn(),
      clearCookie: jest.fn(),
    };
    const req = Object.create(
      Object.defineProperty({}, 'query', {
        get: () => ({}),
        enumerable: true,
      }),
    ) as Record<string, unknown>;
    Object.assign(req, {
      method: 'POST',
      originalUrl: '/api/v1/auth/apple/callback',
      body,
      cookies: {},
      headers: {},
      res,
    });
    res.statusCode = 200;

    const context = {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;

    return { req, res, context };
  };

  /** Lets passport's async steps run before we look at the response. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  const redirectedTo = (res: { setHeader: jest.Mock }) =>
    (res.setHeader.mock.calls as [string, string][]).find(
      ([name]) => name === 'Location',
    )?.[1];

  it('refuses a cancelled sign-in instead of starting a new one', async () => {
    const { res, context } = callbackPost({
      error: 'user_cancelled_authorize',
      state: 'abc',
    });

    let thrown: unknown;
    try {
      void newGuard().canActivate(context);
    } catch (e) {
      thrown = e;
    }

    // The code is what OAuthCallbackFilter redirects the client with.
    expect(thrown).toBeInstanceOf(ExternalSignInRefused);
    expect((thrown as ExternalSignInRefused).code).toBe(
      ExternalSignInError.Cancelled,
    );
    await settle();

    expect(redirectedTo(res)).toBeUndefined();
  });

  it('refuses any other error Apple posts, too', async () => {
    const { res, context } = callbackPost({ error: 'invalid_request' });

    expect(() => newGuard().canActivate(context)).toThrow(
      expect.objectContaining({ code: ExternalSignInError.Failed }) as Error,
    );
    await settle();

    expect(redirectedTo(res)).toBeUndefined();
  });

  it('is what stands between a cancel and the redirect loop', async () => {
    // The control: a body with neither error nor code does reach passport, and
    // passport answers it by redirecting to Apple. That is exactly what a
    // cancel would get without the check above.
    const { res, context } = callbackPost({});

    void newGuard().canActivate(context);
    for (let i = 0; i < 5 && !redirectedTo(res); i++) await settle();

    expect(redirectedTo(res)).toMatch(
      /^https:\/\/appleid\.apple\.com\/auth\/authorize/,
    );
  });
});
