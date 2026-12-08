import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Profile } from 'passport-google-oauth20';
import { GoogleStrategy, isGoogleHostedAddress } from './google.strategy';
import { AuthProvider } from '../enums/auth-provider.enum';

const ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_CALLBACK_URL: 'https://pulse.example.com/api/v1/auth/google/callback',
};

/** A Google profile as passport-google-oauth20's openid parser builds one. */
const profile = (over: Partial<Profile> = {}): Profile =>
  ({
    id: 'google-sub-123',
    displayName: 'Adi Sabag',
    emails: [{ value: 'adi@example.com', verified: true }],
    provider: 'google',
    _raw: '{}',
    _json: {},
    ...over,
  }) as Profile;

describe('GoogleStrategy', () => {
  let strategy: GoogleStrategy;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GoogleStrategy,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => ENV[key] },
        },
      ],
    }).compile();

    strategy = module.get(GoogleStrategy);
  });

  it('normalises a verified Google profile', () => {
    expect(strategy.validate('at', 'rt', profile())).toEqual({
      provider: AuthProvider.GOOGLE,
      providerUserId: 'google-sub-123',
      email: 'adi@example.com',
      emailVerified: true,
      emailHostedByProvider: false,
      displayName: 'Adi Sabag',
    });
  });

  it('keys off the subject id, not the email', () => {
    const moved = strategy.validate(
      'at',
      'rt',
      profile({ emails: [{ value: 'moved@example.com', verified: true }] }),
    );

    // An address can move between Google accounts; the subject cannot. Matching
    // on the email would eventually hand one person's account to another.
    expect(moved.providerUserId).toBe('google-sub-123');
    expect(moved.email).toBe('moved@example.com');
  });

  describe('fails closed on the verification claim', () => {
    it('reads verified: false as not verified', () => {
      const result = strategy.validate(
        'at',
        'rt',
        profile({ emails: [{ value: 'adi@example.com', verified: false }] }),
      );

      expect(result.emailVerified).toBe(false);
    });

    it('reads a MISSING claim as not verified', () => {
      const result = strategy.validate(
        'at',
        'rt',
        profile({
          emails: [
            { value: 'adi@example.com' } as {
              value: string;
              verified: boolean;
            },
          ],
        }),
      );

      // The direction that matters. Defaulting an absent claim to verified
      // reopens the takeover path the whole feature exists to close; refusing a
      // valid sign-in only costs a bug report.
      expect(result.emailVerified).toBe(false);
    });

    it('reads no emails at all as no address and not verified', () => {
      const result = strategy.validate('at', 'rt', profile({ emails: [] }));

      expect(result.email).toBeNull();
      expect(result.emailVerified).toBe(false);
    });
  });

  /**
   * Whether Google *is* the mailbox. Only then is `email_verified` a statement
   * about who holds the address today rather than about who held it once —
   * and the linking gate turns on exactly that.
   */
  describe('emailHostedByProvider', () => {
    const hostedFor = (value: string) =>
      strategy.validate(
        'at',
        'rt',
        profile({ emails: [{ value, verified: true }] }),
      ).emailHostedByProvider;

    it('is true for a Gmail address', () => {
      expect(hostedFor('adi@gmail.com')).toBe(true);
    });

    it('is true for the legacy googlemail.com domain', () => {
      expect(hostedFor('adi@googlemail.com')).toBe(true);
    });

    it('ignores case in the domain, as mail does', () => {
      expect(hostedFor('Adi@GMail.COM')).toBe(true);
    });

    it('is false for an address on any other domain', () => {
      expect(hostedFor('adi@example.com')).toBe(false);
    });

    it('is false for no address at all', () => {
      expect(
        strategy.validate('at', 'rt', profile({ emails: [] }))
          .emailHostedByProvider,
      ).toBe(false);
    });
  });

  describe('isGoogleHostedAddress', () => {
    it('does not trust a Workspace domain, though Google hosts it', () => {
      // Owned by an organisation that reassigns addresses when people leave —
      // the very way a verified claim goes stale.
      expect(isGoogleHostedAddress('adi@company.com')).toBe(false);
    });

    it('reads the domain after the LAST @, not the first', () => {
      expect(isGoogleHostedAddress('adi@gmail.com@evil.example')).toBe(false);
    });

    it('matches the domain exactly, not by suffix or prefix', () => {
      expect(isGoogleHostedAddress('adi@notgmail.com')).toBe(false);
      expect(isGoogleHostedAddress('adi@mail.gmail.com')).toBe(false);
      expect(isGoogleHostedAddress('adi@gmail.com.evil.example')).toBe(false);
    });

    it('is false for something that is not an address', () => {
      expect(isGoogleHostedAddress('gmail.com')).toBe(false);
      expect(isGoogleHostedAddress('@gmail.com')).toBe(false);
    });
  });
});
