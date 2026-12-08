import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { createHash } from 'crypto';
import {
  EmailVerificationService,
  INVALID_TOKEN,
} from './email-verification.service';
import { EmailVerificationToken } from './entities/email-verification-token';
import { UserService } from '../user/user.service';
import { User } from '../user/entities/user.entity';
import { MailService, Mail } from '../mail/mail.service';
import { VERIFICATION_TOKEN_TTL_MS } from '../config/verification';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** Pulls the token out of the link the service mailed. */
const tokenFromMail = (mail: Mail): string =>
  decodeURIComponent(/token=([^\s"&]+)/.exec(mail.text)![1]);

describe('EmailVerificationService', () => {
  let service: EmailVerificationService;
  let rows: EmailVerificationToken[];
  let users: User[];
  let sent: Mail[];
  let userService: { findByEmail: jest.Mock };
  /** Every read of a user row made inside redemption, with its options. */
  let userReads: { lock?: unknown }[];

  const unverified = (over: Partial<User> = {}) =>
    Object.assign(new User(), {
      id: '1',
      email: 'adi@example.com',
      emailVerifiedAt: null,
      ...over,
    });

  beforeEach(async () => {
    rows = [];
    users = [];
    sent = [];
    userReads = [];
    userService = { findByEmail: jest.fn().mockResolvedValue(null) };

    let nextId = 1;
    const tokenRepo = {
      create: (dto: Partial<EmailVerificationToken>) =>
        Object.assign(new EmailVerificationToken(), dto),
      save: (row: EmailVerificationToken) => {
        if (!row.id) {
          row.id = String(nextId++);
          rows.push(row);
        }
        return Promise.resolve(row);
      },
      findOneBy: (where: { tokenHash: string }) =>
        Promise.resolve(
          rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
        ),
    };

    /**
     * The transaction manager redemption runs through.
     *
     * `update` honours the conditional claim: a criteria carrying `usedAt`
     * means `used_at IS NULL` in the real SQL, so a row already burned is not
     * matched and `affected` comes back 0. That is the whole mechanism being
     * tested, so the fake has to model it rather than ignore it.
     */
    const manager = {
      findOne: (
        entity: unknown,
        options: { where: Record<string, string>; lock?: unknown },
      ) => {
        const { where } = options;
        if (entity === EmailVerificationToken) {
          return Promise.resolve(
            rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
          );
        }
        // A fake cannot model `FOR UPDATE`; what it can do is remember that it
        // was asked for, which is what the spec below checks.
        userReads.push(options);
        return Promise.resolve(users.find((u) => u.id === where.id) ?? null);
      },
      update: (
        entity: unknown,
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const matched =
          entity === EmailVerificationToken
            ? rows.filter(
                (r) =>
                  r.tokenHash === criteria.tokenHash &&
                  !('usedAt' in criteria && r.usedAt !== null),
              )
            : users.filter((u) => u.id === criteria.id);

        for (const row of matched) Object.assign(row, patch);

        return Promise.resolve({ affected: matched.length });
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailVerificationService,
        {
          provide: DataSource,
          useValue: {
            transaction: (cb: (m: unknown) => unknown) => cb(manager),
          },
        },
        {
          provide: getRepositoryToken(EmailVerificationToken),
          useValue: tokenRepo,
        },
        { provide: UserService, useValue: userService },
        {
          provide: MailService,
          useValue: {
            isEnabled: true,
            send: jest.fn((mail: Mail) => {
              sent.push(mail);
              return Promise.resolve(true);
            }),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'APP_URL' ? 'https://pulse.example.com/' : undefined,
          },
        },
      ],
    }).compile();

    service = module.get(EmailVerificationService);
  });

  describe('sendTo', () => {
    it('stores only a hash of the token, never the token itself', async () => {
      await service.sendTo(unverified());

      expect(rows).toHaveLength(1);
      const mailed = tokenFromMail(sent[0]);
      expect(rows[0].tokenHash).toBe(sha256(mailed));
      expect(rows[0].tokenHash).not.toBe(mailed);
      expect(JSON.stringify(rows[0])).not.toContain(mailed);
    });

    it('sets an expiry a day out and leaves the token unused', () => {
      return service.sendTo(unverified()).then(() => {
        const ttl = rows[0].expiresAt.getTime() - Date.now();

        expect(ttl).toBeGreaterThan(VERIFICATION_TOKEN_TTL_MS - 5_000);
        expect(ttl).toBeLessThanOrEqual(VERIFICATION_TOKEN_TTL_MS);
        expect(rows[0].usedAt).toBeNull();
      });
    });

    it('builds a link on APP_URL with no doubled slash', async () => {
      await service.sendTo(unverified());

      expect(sent[0].text).toContain(
        'https://pulse.example.com/verify-email?token=',
      );
      expect(sent[0].html).toContain(
        'https://pulse.example.com/verify-email?token=',
      );
      expect(sent[0].to).toBe('adi@example.com');
    });

    it('does nothing for an address that is already confirmed', async () => {
      await service.sendTo(unverified({ emailVerifiedAt: new Date() }));

      expect(rows).toHaveLength(0);
      expect(sent).toHaveLength(0);
    });
  });

  describe('verify', () => {
    /** Issues a link for a stored account, the way signup does. */
    const issueFor = async (over: Partial<User> = {}) => {
      const user = unverified(over);
      users.push(user);
      sent.length = 0;
      await service.sendTo(user);

      return tokenFromMail(sent[0]);
    };

    it('confirms the account and burns the token', async () => {
      const token = await issueFor();

      const result = await service.verify(token);

      expect(result.message).toBe('Email address confirmed.');
      expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
      expect(rows[0].usedAt).toBeInstanceOf(Date);
    });

    it('records the address the link was mailed to', async () => {
      await issueFor();

      expect(rows[0].email).toBe('adi@example.com');
    });

    it('refuses the same token a second time', async () => {
      const token = await issueFor();
      await service.verify(token);
      users[0].emailVerifiedAt = null;

      await expect(service.verify(token)).rejects.toThrow(BadRequestException);
      // Nothing was re-confirmed off the burned token.
      expect(users[0].emailVerifiedAt).toBeNull();
    });

    it('lets exactly one of two simultaneous clicks through', async () => {
      // Two requests can both read an unused row; the claim is what decides
      // between them, and it is in the UPDATE rather than in JavaScript.
      const token = await issueFor();

      const outcomes = await Promise.allSettled([
        service.verify(token),
        service.verify(token),
      ]);

      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(1);
    });

    it('refuses an expired token', async () => {
      const token = await issueFor();
      rows[0].expiresAt = new Date(Date.now() - 1_000);

      await expect(service.verify(token)).rejects.toThrow(BadRequestException);
      expect(users[0].emailVerifiedAt).toBeNull();
      // And it is not burned either: nothing was claimed.
      expect(rows[0].usedAt).toBeNull();
    });

    describe('when the address has changed since the link was mailed', () => {
      it('refuses to confirm the new address', async () => {
        const token = await issueFor();

        // An admin edit through PATCH /user/:id, or any other change of
        // address. The outstanding link proves something about the OLD one.
        users[0].email = 'someone-else@example.com';

        await expect(service.verify(token)).rejects.toThrow(
          BadRequestException,
        );
        // The whole point: a link issued for one address cannot confirm
        // another, or registering with someone else's address and changing it
        // afterwards would leave an account reading as verified for an
        // address nobody proved.
        expect(users[0].emailVerifiedAt).toBeNull();
      });

      /**
       * The check above is a read of the address followed by a write that
       * trusts it, and `PATCH /user/:id` can commit a new address in between.
       * Holding the row for the length of the decision is what makes the two
       * one fact: unlocked, the account ends up marked verified for an address
       * nobody proved, which is the bypass the check exists to close.
       */
      it('holds the account row while it decides', async () => {
        const token = await issueFor();

        await service.verify(token);

        expect(userReads).toHaveLength(1);
        expect(userReads[0].lock).toEqual({ mode: 'pessimistic_write' });
      });

      it('says the same thing it says about every other bad token', async () => {
        const token = await issueFor();
        users[0].email = 'someone-else@example.com';

        const message = await service
          .verify(token)
          .catch((e: Error) => e.message);

        expect(message).toBe(INVALID_TOKEN);
      });

      it('still accepts a difference of letter case', async () => {
        const token = await issueFor();
        users[0].email = 'Adi@Example.com';

        await expect(service.verify(token)).resolves.toBeDefined();
        expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
      });
    });

    it('refuses a token it never issued', async () => {
      await expect(service.verify('not-a-real-token')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('gives the SAME message for unknown, expired and already-used', async () => {
      const used = await issueFor();
      await service.verify(used);

      const expiredToken = await (async () => {
        const t = await issueFor({ id: '2', email: 'two@example.com' });
        rows[1].expiresAt = new Date(Date.now() - 1_000);
        return t;
      })();

      const messages = await Promise.all(
        ['never-existed', used, expiredToken].map((token) =>
          service.verify(token).catch((e: Error) => e.message),
        ),
      );

      // Distinguishable answers would say whether a token ever existed, and so
      // whether a given address has an unconfirmed account here.
      expect(new Set(messages).size).toBe(1);
      expect(messages[0]).toBe(INVALID_TOKEN);
    });
  });

  describe('resendTo', () => {
    it('sends a fresh link for a pending address', async () => {
      userService.findByEmail.mockResolvedValue(unverified());

      service.resendTo('adi@example.com');
      await service.settled();

      expect(sent).toHaveLength(1);
      expect(rows).toHaveLength(1);
    });

    it('answers identically for unknown, pending and already-confirmed', async () => {
      const cases = [
        null,
        unverified(),
        unverified({ emailVerifiedAt: new Date() }),
      ];

      const messages: string[] = [];
      for (const user of cases) {
        userService.findByEmail.mockResolvedValue(user);
        messages.push(service.resendTo('whoever@example.com').message);
        await service.settled();
      }

      expect(new Set(messages).size).toBe(1);
    });

    it('sends nothing for an unknown address', async () => {
      userService.findByEmail.mockResolvedValue(null);

      service.resendTo('ghost@example.com');
      await service.settled();

      expect(sent).toHaveLength(0);
      expect(rows).toHaveLength(0);
    });

    /**
     * Identical response bodies were not enough. Only a pending account did a
     * token write and an HTTP round trip to the mail provider, so the response
     * took measurably longer for one — and the route answered "does this
     * address have an unconfirmed account here?" in its timing instead of its
     * text. Nothing about the address may be awaited before the answer.
     */
    it('answers before any of the work it implies', async () => {
      userService.findByEmail.mockResolvedValue(unverified());

      service.resendTo('adi@example.com');

      // The answer is already in the caller's hands: no token row, and no
      // request to the mail provider, has happened yet.
      expect(rows).toHaveLength(0);
      expect(sent).toHaveLength(0);

      await service.settled();

      expect(rows).toHaveLength(1);
      expect(sent).toHaveLength(1);
    });

    it('sends nothing for an address that is already confirmed', async () => {
      userService.findByEmail.mockResolvedValue(
        unverified({ emailVerifiedAt: new Date() }),
      );

      service.resendTo('adi@example.com');
      await service.settled();

      expect(sent).toHaveLength(0);
    });
  });

  /**
   * The drain runs in `beforeApplicationShutdown`, not
   * `onApplicationShutdown`, because TypeORM destroys the connection pool in
   * the latter and nothing orders two providers inside one phase. An accepted
   * delivery still has a token row to write, so draining alongside the
   * teardown is a race it can lose mid-write.
   */
  describe('shutdown', () => {
    it('waits for work already accepted', async () => {
      userService.findByEmail.mockResolvedValue(unverified());

      service.resendTo('adi@example.com');
      await service.beforeApplicationShutdown();

      // The link is fully sent by the time the hook resolves — which is the
      // whole reason in-flight deliveries are tracked rather than dropped.
      expect(rows).toHaveLength(1);
      expect(sent).toHaveLength(1);
    });

    it('drains in the phase that still has a database', () => {
      // A compile-time assertion as much as a runtime one: the hook Nest calls
      // is the one named here, and the earlier phase is the only one with the
      // pool guaranteed open.
      expect(typeof service.beforeApplicationShutdown).toBe('function');
      expect(
        (service as unknown as Record<string, unknown>).onApplicationShutdown,
      ).toBeUndefined();
    });

    it('stops accepting new work once the drain has started', async () => {
      userService.findByEmail.mockResolvedValue(unverified());
      await service.beforeApplicationShutdown();

      // This phase runs while the HTTP server is still listening, so a request
      // can arrive mid-drain. Queuing it would leave work nothing is waiting
      // for, to be cut off when the pool closes.
      const answer = service.resendTo('adi@example.com');
      await service.settled();

      expect(rows).toHaveLength(0);
      expect(sent).toHaveLength(0);
      // The caller is told the same thing either way: the route is specified
      // to answer without waiting, so its answer carries no state.
      expect(answer.message).toBe(
        service.resendTo('someone@example.com').message,
      );
    });
  });
});
