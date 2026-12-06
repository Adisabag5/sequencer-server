import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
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
  let sent: Mail[];
  let userService: {
    findByEmail: jest.Mock;
    markEmailVerified: jest.Mock;
  };

  const unverified = (over: Partial<User> = {}) =>
    Object.assign(new User(), {
      id: '1',
      email: 'adi@example.com',
      emailVerifiedAt: null,
      ...over,
    });

  beforeEach(async () => {
    rows = [];
    sent = [];
    userService = {
      findByEmail: jest.fn().mockResolvedValue(null),
      markEmailVerified: jest.fn().mockResolvedValue(undefined),
    };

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

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailVerificationService,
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
    const issueFor = async () => {
      await service.sendTo(unverified());
      return tokenFromMail(sent[0]);
    };

    it('confirms the account and burns the token', async () => {
      const token = await issueFor();

      const result = await service.verify(token);

      expect(result.message).toBe('Email address confirmed.');
      expect(userService.markEmailVerified).toHaveBeenCalledWith('1');
      expect(rows[0].usedAt).toBeInstanceOf(Date);
    });

    it('refuses the same token a second time', async () => {
      const token = await issueFor();
      await service.verify(token);

      await expect(service.verify(token)).rejects.toThrow(BadRequestException);
      expect(userService.markEmailVerified).toHaveBeenCalledTimes(1);
    });

    it('refuses an expired token', async () => {
      const token = await issueFor();
      rows[0].expiresAt = new Date(Date.now() - 1_000);

      await expect(service.verify(token)).rejects.toThrow(BadRequestException);
      expect(userService.markEmailVerified).not.toHaveBeenCalled();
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
        sent.length = 0;
        await service.sendTo(unverified({ id: '2' }));
        const t = tokenFromMail(sent[0]);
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

      await service.resendTo('adi@example.com');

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
        messages.push((await service.resendTo('whoever@example.com')).message);
      }

      expect(new Set(messages).size).toBe(1);
    });

    it('sends nothing for an unknown address', async () => {
      userService.findByEmail.mockResolvedValue(null);

      await service.resendTo('ghost@example.com');

      expect(sent).toHaveLength(0);
      expect(rows).toHaveLength(0);
    });

    it('sends nothing for an address that is already confirmed', async () => {
      userService.findByEmail.mockResolvedValue(
        unverified({ emailVerifiedAt: new Date() }),
      );

      await service.resendTo('adi@example.com');

      expect(sent).toHaveLength(0);
    });
  });
});
