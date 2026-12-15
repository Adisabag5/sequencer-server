import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { generateKeyPairSync } from 'crypto';
import { AppleStrategy, APPLE_PRIVATE_RELAY_DOMAIN } from './apple.strategy';
import { AuthProvider } from '../enums/auth-provider.enum';
import { CookieStateStore } from '../oauth-state.store';

const CLIENT_ID = 'com.example.pulse.web';

// A real EC key, so constructing the strategy exercises the same path a real
// .p8 does. passport-apple only signs with it on a token exchange, which no
// test performs.
const { privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const ENV: Record<string, string> = {
  APPLE_CLIENT_ID: CLIENT_ID,
  APPLE_TEAM_ID: 'ABCDE12345',
  APPLE_KEY_ID: 'ABCD123456',
  APPLE_PRIVATE_KEY: privateKey,
  APPLE_CALLBACK_URL: 'https://pulse.example.com/api/v1/auth/apple/callback',
};

describe('AppleStrategy', () => {
  let strategy: AppleStrategy;
  let jwt: JwtService;

  /** An unsigned id_token: the strategy only ever decodes. */
  const idToken = (claims: Record<string, unknown>) =>
    jwt.sign(
      {
        iss: 'https://appleid.apple.com',
        aud: CLIENT_ID,
        sub: 'apple-sub-123',
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      },
      { secret: 'irrelevant-the-strategy-only-decodes' },
    );

  const requestWith = (user?: unknown): Request =>
    ({ body: user === undefined ? {} : { user } }) as Request;

  const validate = (claims: Record<string, unknown> = {}, user?: unknown) =>
    strategy.validate(requestWith(user), 'at', 'rt', idToken(claims));

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [JwtModule.register({})],
      providers: [
        AppleStrategy,
        { provide: ConfigService, useValue: { get: (k: string) => ENV[k] } },
      ],
    }).compile();

    strategy = module.get(AppleStrategy);
    jwt = module.get(JwtService);
  });

  describe('the claims it refuses', () => {
    it('refuses a token from the wrong issuer', () => {
      expect(() => validate({ iss: 'https://evil.example.com' })).toThrow(
        UnauthorizedException,
      );
    });

    it('refuses a token minted for a different client', () => {
      // The failure a wrong Services ID actually produces.
      expect(() => validate({ aud: 'com.example.someone-else' })).toThrow(
        UnauthorizedException,
      );
    });

    it('accepts an aud that is an array containing our client', () => {
      expect(
        validate({ aud: ['com.example.other', CLIENT_ID] }).providerUserId,
      ).toBe('apple-sub-123');
    });

    it('refuses an expired token', () => {
      expect(() =>
        validate({ exp: Math.floor(Date.now() / 1000) - 10 }),
      ).toThrow(UnauthorizedException);
    });

    it('refuses a token with no subject', () => {
      expect(() => validate({ sub: undefined })).toThrow(UnauthorizedException);
    });
  });

  describe('the verification claim', () => {
    it('accepts Apple s string "true"', () => {
      expect(validate({ email_verified: 'true' }).emailVerified).toBe(true);
    });

    it('accepts a real boolean too', () => {
      expect(validate({ email_verified: true }).emailVerified).toBe(true);
    });

    it('reads "false", and a missing claim, as not verified', () => {
      expect(validate({ email_verified: 'false' }).emailVerified).toBe(false);
      expect(validate({}).emailVerified).toBe(false);
    });
  });

  describe('whether Apple hosts the address', () => {
    it.each(['adi@icloud.com', 'adi@me.com', 'adi@MAC.com'])(
      'says yes for %s, an address Apple hosts',
      (email) => {
        expect(
          validate({ email, email_verified: 'true' }).emailHostedByProvider,
        ).toBe(true);
      },
    );

    it('says no for a private relay address, whatever the claims say', () => {
      // The relay is not the person's own address, so it proves nothing about
      // who owns an account that happens to sit on it.
      const result = validate({
        email: `abc123${APPLE_PRIVATE_RELAY_DOMAIN}`,
        is_private_email: 'true',
        email_verified: 'true',
      });

      expect(result.emailHostedByProvider).toBe(false);
    });

    it('says no for an address Apple merely confirmed once', () => {
      const result = validate({
        email: 'adi@example.com',
        email_verified: 'true',
      });

      expect(result.emailHostedByProvider).toBe(false);
    });

    it('says no when there is no address at all', () => {
      expect(validate({}).emailHostedByProvider).toBe(false);
    });
  });

  describe('the first authorization, which happens once', () => {
    it('takes the name from the user form field', () => {
      const result = validate(
        { email: 'adi@example.com', email_verified: 'true' },
        JSON.stringify({
          name: { firstName: 'Adi', lastName: 'Sabag' },
        }),
      );

      expect(result.displayName).toBe('Adi Sabag');
    });

    it('ignores an email in the user form field', () => {
      // The field is part of the body the browser POSTs to a public callback,
      // so anyone replaying one can attach whatever address they like. Taking
      // it would hand ExternalIdentityService an address Apple never vouched
      // for, and that gate is what the whole email-verification work exists to
      // make trustworthy.
      const result = validate(
        { email: 'real@example.com', email_verified: 'true' },
        JSON.stringify({
          name: { firstName: 'Adi' },
          email: 'victim@example.com',
        }),
      );

      expect(result.email).toBe('real@example.com');
    });

    it('does not invent an address when the id_token carries none', () => {
      const result = validate(
        {},
        JSON.stringify({ email: 'victim@example.com' }),
      );

      expect(result.email).toBeNull();
    });

    it('reads the id_token s email on a repeat authorization', () => {
      const result = validate({
        email: 'adi@example.com',
        email_verified: 'true',
      });

      expect(result.email).toBe('adi@example.com');
      expect(result.displayName).toBeNull();
    });

    it('survives a malformed user field rather than failing the sign-in', () => {
      // It is a JSON string in a form field, so malformed is possible — and the
      // name is decoration, not a reason to refuse someone entry.
      const result = validate(
        { email: 'adi@example.com', email_verified: 'true' },
        '{not json',
      );

      expect(result.email).toBe('adi@example.com');
      expect(result.displayName).toBeNull();
    });

    it('handles a first name with no last name', () => {
      const result = validate(
        { email_verified: 'true' },
        JSON.stringify({ name: { firstName: 'Adi' } }),
      );

      expect(result.displayName).toBe('Adi');
    });
  });

  describe('what passport needs it to look like', () => {
    /**
     * passport-oauth2 reads `verify.length`: 6 gets `(req, accessToken,
     * refreshToken, params, profile, verified)`, anything else gets the
     * five-argument form with `params` dropped — and `params` is where
     * passport-apple puts the id_token. At 5, `idToken` receives the (always
     * empty) profile instead and every sign-in fails with "no usable
     * identity", with nothing in the log to say why.
     */
    it('presents a six-argument verify callback', () => {
      const verify = (
        strategy as unknown as { _verify: (...a: never[]) => void }
      )._verify;

      expect(verify).toHaveLength(6);
    });

    it('uses the cookie state store rather than a session', () => {
      const store = (strategy as unknown as { _stateStore: unknown })
        ._stateStore;

      expect(store).toBeInstanceOf(CookieStateStore);
    });

    /**
     * And this is what lets that store run at all: passport-apple sets its own
     * `options.state`, and passport-oauth2 treats a non-empty string there as
     * "the caller manages state", skipping both store() and verify(). The
     * parameter would still round-trip, checked against nothing.
     */
    it('removes the state passport-apple sets for itself', () => {
      const options: { state?: string } = {};

      const params = strategy.authorizationParams(options);

      expect(options.state).toBeUndefined();
      expect(params.state).toBeUndefined();
      // The rest of what Apple requires is untouched.
      expect(params.response_mode).toBe('form_post');
      expect(params.response_type).toBe('code id_token');
    });
  });

  it('normalises to the APPLE provider, keyed on sub', () => {
    expect(
      validate({ email: 'adi@example.com', email_verified: 'true' }),
    ).toEqual({
      provider: AuthProvider.APPLE,
      providerUserId: 'apple-sub-123',
      email: 'adi@example.com',
      emailVerified: true,
      emailHostedByProvider: false,
      displayName: null,
    });
  });
});
