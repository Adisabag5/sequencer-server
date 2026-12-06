import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Profile } from 'passport-google-oauth20';
import { GoogleStrategy } from './google.strategy';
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
});
