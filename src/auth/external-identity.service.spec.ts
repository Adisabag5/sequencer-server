import { Test, TestingModule } from '@nestjs/testing';
import { HttpStatus } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ExternalIdentityService,
  ExternalProfile,
  ACCOUNT_MOVED,
  LINK_REQUIRED,
  LOCAL_ACCOUNT_UNVERIFIED,
  UNVERIFIED_AT_PROVIDER,
} from './external-identity.service';
import {
  ExternalSignInError,
  ExternalSignInRefused,
} from './external-sign-in-error';
import { EmailVerificationService } from './email-verification.service';
import { AuthIdentity } from './entities/auth-identity';
import { AuthProvider } from './enums/auth-provider.enum';
import { AuthService } from './auth.service';
import { UserService } from '../user/user.service';
import { ProfileService } from '../profile/profile.service';
import { User } from '../user/entities/user.entity';
import { Profile } from '../profile/entities/profile.entity';

const googleProfile = (
  over: Partial<ExternalProfile> = {},
): ExternalProfile => ({
  provider: AuthProvider.GOOGLE,
  providerUserId: 'google-sub-123',
  email: 'adi@example.com',
  emailVerified: true,
  // The service reads the flag and never the domain: deciding which domains
  // a provider hosts is the strategy's job (see google.strategy.spec.ts), so
  // the rule here stays provider-agnostic. Hosted by default, because that is
  // the path on which linking is allowed at all.
  emailHostedByProvider: true,
  displayName: 'Adi',
  ...over,
});

/** A refusal is pointed at by its code, which is what the client sees. */
const notHosted = { emailHostedByProvider: false };

/** What GoogleStrategy.validate() returns for a profile with no emails. */
const NO_ADDRESS_RELEASED = {
  email: null,
  emailVerified: false,
  emailHostedByProvider: false,
};

describe('ExternalIdentityService', () => {
  let service: ExternalIdentityService;
  let identities: AuthIdentity[];
  let users: User[];
  let saved: unknown[];
  let userService: { findByEmail: jest.Mock };
  /** Every read of a user row made while linking, with its options. */
  let userReads: { lock?: unknown }[];
  let profileService: { createForUser: jest.Mock };
  let authService: { startSessionFor: jest.Mock };
  let emailVerification: { sendTo: jest.Mock };
  /** True only while a transaction callback is running. */
  let inTransaction: boolean;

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
    userReads = [];
    inTransaction = false;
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
      /**
       * Only ever asked for a User, and asked for it with a lock: the gate is a
       * read followed by a write, so the row has to be held for the length of
       * the decision. The fake cannot model locking, so a spec below asserts
       * the lock was requested instead.
       */
      findOne: (
        entity: unknown,
        options: { where: Record<string, string>; lock?: unknown },
      ) => {
        expect(entity).toBe(User);
        userReads.push(options);
        return Promise.resolve(
          users.find((u) => u.id === options.where.id) ?? null,
        );
      },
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

    emailVerification = { sendTo: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExternalIdentityService,
        { provide: EmailVerificationService, useValue: emailVerification },
        { provide: getRepositoryToken(AuthIdentity), useValue: identityRepo },
        { provide: UserService, useValue: userService },
        { provide: ProfileService, useValue: profileService },
        { provide: AuthService, useValue: authService },
        {
          provide: DataSource,
          useValue: {
            transaction: async (cb: (m: unknown) => unknown) => {
              inTransaction = true;
              try {
                return await cb(manager);
              } finally {
                inTransaction = false;
              }
            },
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
      // In `users` as well as returned by findByEmail: the gate re-reads the
      // row under a lock and decides from that, not from the match.
      const user = verifiedUser({ emailVerifiedAt: null });
      users.push(user);
      userService.findByEmail.mockResolvedValue(user);

      const refusal = await refusalOf(service.signIn(googleProfile()));

      expect(refusal.code).toBe(ExternalSignInError.AccountUnconfirmed);
      expect(refusal.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(refusal.message).toBe(LOCAL_ACCOUNT_UNVERIFIED);
      // Nothing was linked and no session was started.
      expect(identities).toHaveLength(0);
      expect(authService.startSessionFor).not.toHaveBeenCalled();
    });

    it('refuses when the PROVIDER has not confirmed the address', async () => {
      const refusal = await refusalOf(
        service.signIn(googleProfile({ emailVerified: false })),
      );

      expect(refusal.code).toBe(ExternalSignInError.ProviderUnverified);
      expect(refusal.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      expect(refusal.message).toBe(UNVERIFIED_AT_PROVIDER);
      expect(users).toHaveLength(0);
    });

    it('refuses when the provider released no address', async () => {
      // The shape the strategy really produces with no emails — no address
      // means no verified address and no hosted one, all three at once (see
      // "reads no emails at all" in google.strategy.spec.ts). With only
      // `email: null` the verification check never fired, so the test passed
      // while a real profile was told to confirm an address it never shared.
      const refusal = await refusalOf(
        service.signIn(googleProfile(NO_ADDRESS_RELEASED)),
      );

      expect(refusal.code).toBe(ExternalSignInError.NoEmail);
      expect(refusal.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      expect(users).toHaveLength(0);
    });

    it('links when our account HAS confirmed its address', async () => {
      const user = verifiedUser();
      users.push(user);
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

    /**
     * The gate is a read of the account's address and its verification
     * followed by a write that trusts both, so the row has to be held for the
     * length of the decision. `PATCH /user/:id` changes an address and clears
     * its verification in its own transaction, and unlocked the interleaving
     * is: match on the address, admin commits a new one, link anyway.
     */
    it('holds the account row while it decides', async () => {
      const user = verifiedUser();
      users.push(user);
      userService.findByEmail.mockResolvedValue(user);

      await service.signIn(googleProfile());

      expect(userReads).toHaveLength(1);
      expect(userReads[0].lock).toEqual({ mode: 'pessimistic_write' });
    });

    it('refuses when the address moved out from under the match', async () => {
      // What findByEmail matched on, and what the row says by the time the
      // lock is held: an admin edit committed in between. Linking now would
      // attach a Google identity to an account that no longer has the address
      // the match was made on — and whose verification has just been
      // withdrawn along with it.
      userService.findByEmail.mockResolvedValue(verifiedUser());
      users.push(verifiedUser({ email: 'someone-else@example.com' }));

      const refusal = await refusalOf(service.signIn(googleProfile()));

      expect(refusal.code).toBe(ExternalSignInError.AccountMoved);
      expect(refusal.message).toBe(ACCOUNT_MOVED);
      expect(identities).toHaveLength(0);
      expect(authService.startSessionFor).not.toHaveBeenCalled();
    });

    it('refuses when the account is gone entirely', async () => {
      // Deleted mid-flight. There is nothing to link to, and nothing to guess.
      userService.findByEmail.mockResolvedValue(verifiedUser());

      const refusal = await refusalOf(service.signIn(googleProfile()));

      expect(refusal.code).toBe(ExternalSignInError.AccountMoved);
      expect(identities).toHaveLength(0);
    });

    /**
     * The review finding behind this rule: `email_verified` says the provider
     * confirmed the address once, for that account, and it stays true after
     * the mailbox changes hands. Someone holding an old Google account for
     * `alice@oldcorp.com` would otherwise be linked straight into the Pulse
     * account the address's *current* owner registered and confirmed.
     */
    describe('an address the provider does not host', () => {
      it('is not linked, even to a confirmed account', async () => {
        const user = verifiedUser();
        users.push(user);
        userService.findByEmail.mockResolvedValue(user);

        const refusal = await refusalOf(
          service.signIn(googleProfile(notHosted)),
        );

        expect(refusal.code).toBe(ExternalSignInError.LinkRequired);
        expect(refusal.getStatus()).toBe(HttpStatus.CONFLICT);
        expect(refusal.message).toBe(LINK_REQUIRED);
        expect(identities).toHaveLength(0);
        expect(authService.startSessionFor).not.toHaveBeenCalled();
      });

      it('is refused before the account row is locked', async () => {
        // A fact about the provider's profile, not about our row: there is
        // nothing to hold the row for.
        const user = verifiedUser();
        users.push(user);
        userService.findByEmail.mockResolvedValue(user);

        await refusalOf(service.signIn(googleProfile(notHosted)));

        expect(userReads).toHaveLength(0);
      });

      it('does not change how a KNOWN identity signs in', async () => {
        // Path 1 decides nothing from the address: the link already exists.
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

        await service.signIn(googleProfile(notHosted));

        expect(authService.startSessionFor).toHaveBeenCalledWith(user);
      });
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

    it('marks a hosted address confirmed from the provider s claim', async () => {
      await service.signIn(googleProfile({ email: 'new@example.com' }));

      // Not null-and-mail-them: where Google hosts the mailbox its word is
      // current, and leaving it unset would nag them AND trip the gate above
      // if they later link another provider.
      expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('leaves any other address unconfirmed, and mails the link', async () => {
      await service.signIn(
        googleProfile({ email: 'new@example.com', ...notHosted }),
      );

      // The claim may be years stale. Confirmed from it, the account would be
      // one the gate above trusts — for an address nobody proved.
      expect(users[0].emailVerifiedAt).toBeNull();
      expect(emailVerification.sendTo).toHaveBeenCalledWith(users[0]);
      // Unconfirmed accounts work normally: the sign-in still goes through.
      expect(authService.startSessionFor).toHaveBeenCalledWith(users[0]);
    });

    it('mails after the account is committed, not inside the transaction', async () => {
      // sendTo never throws, but it does wait on the mail provider; holding a
      // transaction open across that is lock time bought for nothing.
      const sentInsideTransaction: boolean[] = [];
      emailVerification.sendTo.mockImplementation(() => {
        sentInsideTransaction.push(inTransaction);
        return Promise.resolve();
      });

      await service.signIn(
        googleProfile({ email: 'new@example.com', ...notHosted }),
      );

      expect(sentInsideTransaction).toEqual([false]);
    });

    it('creates all three rows through one transaction', async () => {
      await service.signIn(googleProfile({ email: 'new@example.com' }));

      // A committed user with no identity is an account nobody can sign in to.
      expect(saved.filter((r) => r instanceof User)).toHaveLength(1);
      expect(saved.filter((r) => r instanceof AuthIdentity)).toHaveLength(1);
    });
  });
});

async function refusalOf(
  promise: Promise<unknown>,
): Promise<ExternalSignInRefused> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExternalSignInRefused);
    return error as ExternalSignInRefused;
  }

  throw new Error('expected the sign-in to be refused, and it was not');
}
