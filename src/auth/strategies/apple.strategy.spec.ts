import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { generateKeyPairSync } from 'crypto';
import { AppleStrategy, APPLE_PRIVATE_RELAY_DOMAIN } from './apple.strategy';
import { AuthProvider } from '../enums/auth-provider.enum';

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

  describe('private relay addresses', () => {
    it('flags is_private_email', () => {
      const result = validate({
        email: 'abc123@privaterelay.appleid.com',
        is_private_email: 'true',
        email_verified: 'true',
      });

      expect(result.emailIsProxied).toBe(true);
    });

    it('flags the relay domain even if the claim is missing', () => {
      // Belt and braces: the domain is the ground truth, the claim is a hint.
      const result = validate({
        email: `abc123${APPLE_PRIVATE_RELAY_DOMAIN}`,
        email_verified: 'true',
      });

      expect(result.emailIsProxied).toBe(true);
    });

    it('does not flag a real address', () => {
      const result = validate({
        email: 'adi@example.com',
        email_verified: 'true',
      });

      expect(result.emailIsProxied).toBe(false);
    });
  });

  describe('the first authorization, which happens once', () => {
    it('takes the name and email from the user form field', () => {
      const result = validate(
        { email: 'fallback@example.com', email_verified: 'true' },
        JSON.stringify({
          name: { firstName: 'Adi', lastName: 'Sabag' },
          email: 'adi@example.com',
        }),
      );

      expect(result.displayName).toBe('Adi Sabag');
      // Preferred over the id_token's, because Apple sends it only once.
      expect(result.email).toBe('adi@example.com');
    });

    it('falls back to the id_token on a repeat authorization', () => {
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

  it('normalises to the APPLE provider, keyed on sub', () => {
    expect(
      validate({ email: 'adi@example.com', email_verified: 'true' }),
    ).toEqual({
      provider: AuthProvider.APPLE,
      providerUserId: 'apple-sub-123',
      email: 'adi@example.com',
      emailVerified: true,
      emailIsProxied: false,
      displayName: null,
    });
  });
});
