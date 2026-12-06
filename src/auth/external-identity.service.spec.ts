import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ExternalIdentityService,
  ExternalProfile,
  LOCAL_ACCOUNT_UNVERIFIED,
  PROXY_EMAIL_PASSWORD_ACCOUNT,
  UNVERIFIED_AT_PROVIDER,
} from './external-identity.service';
import { AuthIdentity } from './entities/auth-identity';
import { AuthProvider } from './enums/auth-provider.enum';
import { AuthService } from './auth.service';
import { UserService } from '../user/user.service';
import { ProfileService } from '../profile/profile.service';
import { User } from '../user/entities/user.entity';
import { Profile } from '../profile/entities/profile.entity';

const RELAY_EMAIL = 'abc123xyz@privaterelay.appleid.com';

const googleProfile = (
  over: Partial<ExternalProfile> = {},
): ExternalProfile => ({
  provider: AuthProvider.GOOGLE,
  providerUserId: 'google-sub-123',
  email: 'adi@example.com',
  emailVerified: true,
  displayName: 'Adi',
  ...over,
});

/** Apple, reaching the same service through the relay-address path. */
const appleProfile = (
  over: Partial<ExternalProfile> = {},
): ExternalProfile => ({
  provider: AuthProvider.APPLE,
  providerUserId: 'apple-sub-123',
  email: RELAY_EMAIL,
  emailVerified: true,
  emailIsProxied: true,
  displayName: 'Adi Sabag',
  ...over,
});

describe('ExternalIdentityService', () => {
  let service: ExternalIdentityService;
  let identities: AuthIdentity[];
  let users: User[];
  let saved: unknown[];
  let userService: { findByEmail: jest.Mock };
  let profileService: { createForUser: jest.Mock };
  let authService: { startSessionFor: jest.Mock };

  const verifiedUser = (over: Partial<User> = {}) =>
    Object.assign(new User(), {
      id: '1',
      email: 'adi@example.com',
      emailVerifiedAt: new Date(),
      ...over,
    });

  beforeEach(async () => {
    identities = [];
    users = [];
    saved = [];
    let nextIdentityId = 1;
    let nextUserId = 10;

    const identityRepo = {
      findOne: ({ where }: { where: Partial<AuthIdentity> }) => {
        const row =
          identities.find(
            (i) =>
              i.provider === where.provider &&
              i.providerUserId === where.providerUserId,
          ) ?? null;
        if (row) row.user = users.find((u) => u.id === row.userId)!;
        return Promise.resolve(row);
      },
      findOneBy: (where: Partial<AuthIdentity>) =>
        Promise.resolve(
          identities.find(
            (i) => i.userId === where.userId && i.provider === where.provider,
          ) ?? null,
        ),
      create: (dto: Partial<AuthIdentity>) =>
        Object.assign(new AuthIdentity(), dto),
      save: (row: AuthIdentity) => {
        if (!row.id) {
          row.id = String(nextIdentityId++);
          identities.push(row);
        }
        return Promise.resolve(row);
      },
    };

    const manager = {
      create: (entity: unknown, dto: Record<string, unknown>) => {
        if (entity === User) return Object.assign(new User(), dto);
        if (entity === AuthIdentity)
          return Object.assign(new AuthIdentity(), dto);
        return Object.assign(new Profile(), dto);
      },
      save: (row: User | AuthIdentity | Profile) => {
        saved.push(row);
        if (row instanceof User) {
          row.id ||= String(nextUserId++);
          users.push(row);
        }
        if (row instanceof AuthIdentity) {
          row.id ||= String(nextIdentityId++);
          identities.push(row);
        }
        return Promise.resolve(row);
      },
    };

    userService = { findByEmail: jest.fn().mockResolvedValue(null) };
    profileService = { createForUser: jest.fn().mockResolvedValue({}) };
    authService = {
      startSessionFor: jest.fn((user: User) =>
        Promise.resolve({ access_token: 'a', user }),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExternalIdentityService,
        { provide: getRepositoryToken(AuthIdentity), useValue: identityRepo },
        { provide: UserService, useValue: userService },
        { provide: ProfileService, useValue: profileService },
        { provide: AuthService, useValue: authService },
        {
          provide: DataSource,
          useValue: {
            transaction: (cb: (m: unknown) => unknown) => cb(manager),
          },
        },
      ],
    }).compile();

    service = module.get(ExternalIdentityService);
  });

  describe('a known identity', () => {
    it('signs the existing user straight in', async () => {
      const user = verifiedUser();
      users.push(user);
      identities.push(
        Object.assign(new AuthIdentity(), {
          id: '1',
          userId: '1',
          provider: AuthProvider.GOOGLE,
          providerUserId: 'google-sub-123',
          passwordHash: null,
        }),
      );

      await service.signIn(googleProfile());

      expect(authService.startSessionFor).toHaveBeenCalledWith(user);
      expect(identities).toHaveLength(1);
      expect(userService.findByEmail).not.toHaveBeenCalled();
    });

    it('does not re-check the provider s verification for an established link', async () => {
      const user = verifiedUser();
      users.push(user);
      identities.push(
        Object.assign(new AuthIdentity(), {
          id: '1',
          userId: '1',
          provider: AuthProvider.GOOGLE,
          providerUserId: 'google-sub-123',
          passwordHash: null,
        }),
      );

      // Re-deciding this every sign-in would lock someone out of their own
      // account over a change at the provider.
      await expect(
        service.signIn(googleProfile({ emailVerified: false })),
      ).resolves.toBeDefined();
    });
  });

  describe('the gate', () => {
    it('refuses to link when OUR account has an unconfirmed address', async () => {
      userService.findByEmail.mockResolvedValue(
        verifiedUser({ emailVerifiedAt: null }),
      );

      await expect(service.signIn(googleProfile())).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(await messageOf(service.signIn(googleProfile()))).toBe(
        LOCAL_ACCOUNT_UNVERIFIED,
      );
      // Nothing was linked and no session was started.
      expect(identities).toHaveLength(0);
      expect(authService.startSessionFor).not.toHaveBeenCalled();
    });

    it('refuses when the PROVIDER has not confirmed the address', async () => {
      await expect(
        service.signIn(googleProfile({ emailVerified: false })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(
        await messageOf(
          service.signIn(googleProfile({ emailVerified: false })),
        ),
      ).toBe(UNVERIFIED_AT_PROVIDER);
      expect(users).toHaveLength(0);
    });

    it('refuses when the provider released no address', async () => {
      await expect(
        service.signIn(googleProfile({ email: null })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(users).toHaveLength(0);
    });

    it('links when our account HAS confirmed its address', async () => {
      const user = verifiedUser();
      userService.findByEmail.mockResolvedValue(user);

      await service.signIn(googleProfile());

      expect(identities).toHaveLength(1);
      expect(identities[0]).toMatchObject({
        userId: '1',
        provider: AuthProvider.GOOGLE,
        providerUserId: 'google-sub-123',
        passwordHash: null,
      });
      expect(authService.startSessionFor).toHaveBeenCalledWith(user);
    });
  });

  describe('a proxied address (Apple s private relay)', () => {
    const passwordIdentity = (userId: string) =>
      Object.assign(new AuthIdentity(), {
        id: '99',
        userId,
        provider: AuthProvider.PASSWORD,
        providerUserId: null,
        passwordHash: '$2b$10$hash',
      });

    it('refuses to link onto an account that has a password', async () => {
      const user = verifiedUser({ email: RELAY_EMAIL });
      users.push(user);
      identities.push(passwordIdentity(user.id));
      userService.findByEmail.mockResolvedValue(user);

      expect(await messageOf(service.signIn(appleProfile()))).toBe(
        PROXY_EMAIL_PASSWORD_ACCOUNT,
      );
      await expect(service.signIn(appleProfile())).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(
        identities.filter((i) => i.provider === AuthProvider.APPLE),
      ).toHaveLength(0);
    });

    it('refuses even though that account confirmed its address', async () => {
      // This is the case the ordinary gate would wave through: confirmed, so
      // path 2 links it. The relay address is still not the person's own, so
      // it says nothing about who set that password.
      const user = verifiedUser({ email: RELAY_EMAIL });
      users.push(user);
      identities.push(passwordIdentity(user.id));
      userService.findByEmail.mockResolvedValue(user);

      await expect(service.signIn(appleProfile())).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('links back onto a password-less account on the same relay', async () => {
      // Almost always an account WE created from this same relay on an earlier
      // sign-in: the address is stable per (Apple ID, Services ID) pair.
      const user = verifiedUser({ email: RELAY_EMAIL });
      users.push(user);
      userService.findByEmail.mockResolvedValue(user);

      await service.signIn(appleProfile());

      expect(
        identities.filter((i) => i.provider === AuthProvider.APPLE),
      ).toHaveLength(1);
      expect(authService.startSessionFor).toHaveBeenCalledWith(user);
    });

    it('creates an account on a relay address like any other', async () => {
      await service.signIn(appleProfile());

      expect(users).toHaveLength(1);
      expect(users[0].email).toBe(RELAY_EMAIL);
      expect(identities[0].provider).toBe(AuthProvider.APPLE);
    });

    it('still refuses an unconfirmed local account first', async () => {
      // Order matters only for which message they get; both are a 409.
      userService.findByEmail.mockResolvedValue(
        verifiedUser({ email: RELAY_EMAIL, emailVerifiedAt: null }),
      );

      expect(await messageOf(service.signIn(appleProfile()))).toBe(
        LOCAL_ACCOUNT_UNVERIFIED,
      );
    });
  });

  describe('a first-time Google user', () => {
    it('creates a user with no password identity, a profile and a GOOGLE row', async () => {
      await service.signIn(googleProfile({ email: 'new@example.com' }));

      expect(users).toHaveLength(1);
      expect(users[0].email).toBe('new@example.com');

      expect(profileService.createForUser).toHaveBeenCalledWith(
        expect.anything(),
        users[0].id,
        'new@example.com',
      );

      expect(identities).toHaveLength(1);
      expect(identities[0].provider).toBe(AuthProvider.GOOGLE);
      expect(identities[0].passwordHash).toBeNull();
      expect(identities.some((i) => i.provider === AuthProvider.PASSWORD)).toBe(
        false,
      );
    });

    it('marks the address confirmed from the provider s claim', async () => {
      await service.signIn(googleProfile({ email: 'new@example.com' }));

      // Not null-and-mail-them: Google already proved it, and leaving it unset
      // would nag them AND trip the gate above if they later link Apple.
      expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('creates all three rows through one transaction', async () => {
      await service.signIn(googleProfile({ email: 'new@example.com' }));

      // A committed user with no identity is an account nobody can sign in to.
      expect(saved.filter((r) => r instanceof User)).toHaveLength(1);
      expect(saved.filter((r) => r instanceof AuthIdentity)).toHaveLength(1);
    });
  });
});

async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'did not throw';
  } catch (error) {
    return (error as Error).message;
  }
}
