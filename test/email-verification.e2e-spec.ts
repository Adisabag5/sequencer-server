import { Test, TestingModule } from '@nestjs/testing';
import {
  ClassSerializerInterceptor,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuthController } from './../src/auth/auth.controller';
import { AuthService } from './../src/auth/auth.service';
import { EmailVerificationService } from './../src/auth/email-verification.service';
import { EmailVerificationToken } from './../src/auth/entities/email-verification-token';
import { RefreshToken } from './../src/auth/entities/refresh-token';
import { JwtStrategy } from './../src/auth/strategies/jwt.strategy';
import { JwtAuthGuard } from './../src/auth/guards/jwt-auth.guard';
import { UserService } from './../src/user/user.service';
import { INVALID_TOKEN } from './../src/auth/email-verification.service';
import { User } from './../src/user/entities/user.entity';
import { ProfileController } from './../src/profile/profile.controller';
import { ProfileService } from './../src/profile/profile.service';
import { Profile } from './../src/profile/entities/profile.entity';
import { MailService, Mail } from './../src/mail/mail.service';
import { AuthIdentity } from './../src/auth/entities/auth-identity';
import { AuthProvider } from './../src/auth/enums/auth-provider.enum';

const ACCESS_SECRET = 'access-secret-at-least-32-characters!!!';

const TEST_CONFIG: Record<string, string> = {
  JWT_SECRET: ACCESS_SECRET,
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_SECRET: 'refresh-secret-at-least-32-characters!!',
  JWT_REFRESH_EXPIRES_IN: '7d',
  NODE_ENV: 'test',
  APP_URL: 'https://pulse.example.com',
};

/**
 * The whole flow, end to end: signup mails a link, the link confirms the
 * address, and /profiles/me reports it. Everything an e2e can cover without a
 * provider — which is all of it, because the mail layer is a seam by design.
 */
describe('Email verification (e2e)', () => {
  let app: INestApplication<App>;
  let sent: Mail[];
  let users: User[];
  let verificationTokens: EmailVerificationToken[];
  let identities: AuthIdentity[];

  const credentials = { email: 'adi@example.com', password: 'password123' };

  /** The token out of the link that was actually mailed. */
  const mailedToken = (index = 0): string =>
    decodeURIComponent(/token=([^\s"&]+)/.exec(sent[index].text)![1]);

  beforeEach(async () => {
    sent = [];
    users = [];
    verificationTokens = [];
    identities = [];
    const profiles: Profile[] = [];
    let nextIdentityId = 1;
    const sessions: RefreshToken[] = [];
    let nextUserId = 1;
    let nextProfileId = 1;
    let nextTokenId = 1;
    let nextSessionId = 1;

    const match = <T extends object>(row: T, where: Partial<T>) =>
      Object.entries(where).every(
        ([key, value]) => row[key as keyof T] === value,
      );

    const userRepo = {
      findOneBy: (where: Partial<User>) =>
        Promise.resolve(users.find((u) => match(u, where)) ?? null),
      create: (dto: Partial<User>) => Object.assign(new User(), dto),
      save: (user: User) => {
        if (!user.id) {
          user.id = String(nextUserId++);
          user.createdAt = new Date();
          users.push(user);
        }
        return Promise.resolve(user);
      },
      update: (where: { id: string }, patch: Partial<User>) => {
        const row = users.find((u) => u.id === where.id);
        if (row) Object.assign(row, patch);
        return Promise.resolve({ affected: row ? 1 : 0 });
      },
    };

    const profileRepo = {
      findOneBy: (where: Partial<Profile>) =>
        Promise.resolve(profiles.find((p) => match(p, where)) ?? null),
      findOne: ({ where }: { where: Partial<Profile> }) => {
        const row = profiles.find((p) => match(p, where)) ?? null;
        // Stands in for `relations: { user: true }`.
        if (row) row.user = users.find((u) => u.id === row.userId)!;
        return Promise.resolve(row);
      },
      create: (dto: Partial<Profile>) => Object.assign(new Profile(), dto),
      save: (row: Profile) => {
        if (!row.id) {
          row.id = String(nextProfileId++);
          profiles.push(row);
        }
        return Promise.resolve(row);
      },
    };

    const identityRepo = {
      findOneBy: (where: Partial<AuthIdentity>) =>
        Promise.resolve(identities.find((i) => match(i, where)) ?? null),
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

    const tokenRepo = {
      create: (dto: Partial<EmailVerificationToken>) =>
        Object.assign(new EmailVerificationToken(), dto),
      save: (row: EmailVerificationToken) => {
        if (!row.id) {
          row.id = String(nextTokenId++);
          verificationTokens.push(row);
        }
        return Promise.resolve(row);
      },
      findOneBy: (where: { tokenHash: string }) =>
        Promise.resolve(
          verificationTokens.find((r) => r.tokenHash === where.tokenHash) ??
            null,
        ),
    };

    const refreshRepo = {
      create: (dto: Partial<RefreshToken>) =>
        Object.assign(new RefreshToken(), dto),
      save: (row: RefreshToken) => {
        if (!row.id) {
          row.id = String(nextSessionId++);
          sessions.push(row);
        }
        return Promise.resolve(row);
      },
      findOne: () => Promise.resolve(null),
      findOneBy: () => Promise.resolve(null),
      update: () => Promise.resolve({ affected: 0 }),
      delete: () => Promise.resolve({ affected: 0 }),
    };

    const manager = {
      findOneBy: (_entity: unknown, where: Partial<Profile>) =>
        Promise.resolve(profiles.find((p) => match(p, where)) ?? null),
      // Dispatch on the entity class, not the shape of the dto: UserService
      // now creates a User, a Profile and an AuthIdentity through this.
      create: (entity: unknown, dto: Record<string, unknown>) => {
        if (entity === User) return Object.assign(new User(), dto);
        if (entity === AuthIdentity)
          return Object.assign(new AuthIdentity(), dto);
        return Object.assign(new Profile(), dto);
      },
      save: (row: User | Profile | AuthIdentity) => {
        if (row instanceof User) return userRepo.save(row);
        if (row instanceof AuthIdentity) return identityRepo.save(row);
        return profileRepo.save(row);
      },

      // Redemption runs inside a transaction now, so the manager has to serve
      // the reads and the conditional claim as well as the writes.
      findOne: (
        entity: unknown,
        { where }: { where: Record<string, string> },
      ) =>
        entity === EmailVerificationToken
          ? Promise.resolve(
              verificationTokens.find((r) => r.tokenHash === where.tokenHash) ??
                null,
            )
          : Promise.resolve(users.find((u) => u.id === where.id) ?? null),

      update: (
        entity: unknown,
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        // A criteria carrying `usedAt` is the `used_at IS NULL` claim: a row
        // already burned must not match, or two clicks both succeed.
        const matched =
          entity === EmailVerificationToken
            ? verificationTokens.filter(
                (r) =>
                  r.tokenHash === criteria.tokenHash &&
                  !('usedAt' in criteria && r.usedAt !== null),
              )
            : users.filter((u) => u.id === criteria.id);

        for (const row of matched) Object.assign(row, patch);

        return Promise.resolve({ affected: matched.length });
      },
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: ACCESS_SECRET,
          signOptions: { expiresIn: '15m' },
        }),
      ],
      controllers: [AuthController, ProfileController],
      providers: [
        AuthService,
        EmailVerificationService,
        UserService,
        ProfileService,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => TEST_CONFIG[key] },
        },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(Profile), useValue: profileRepo },
        { provide: getRepositoryToken(RefreshToken), useValue: refreshRepo },
        { provide: getRepositoryToken(AuthIdentity), useValue: identityRepo },
        {
          provide: getRepositoryToken(EmailVerificationToken),
          useValue: tokenRepo,
        },
        {
          provide: DataSource,
          useValue: {
            transaction: (cb: (m: unknown) => unknown) => cb(manager),
          },
        },
        // Captures instead of sending. The real service is a no-op without an
        // API key anyway; this one lets the test read the link.
        {
          provide: MailService,
          useValue: {
            isEnabled: true,
            send: (m: Mail) => {
              sent.push(m);
              return Promise.resolve(true);
            },
          },
        },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalInterceptors(
      new ClassSerializerInterceptor(app.get(Reflector)),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const signup = () =>
    request(app.getHttpServer()).post('/auth/signup').send(credentials);

  const tokenFor = async (): Promise<string> => {
    const response = await signup().expect(201);
    return (response.body as { access_token: string }).access_token;
  };

  describe('signup', () => {
    it('still returns 201 with a session, and mails a link', async () => {
      const response = await signup().expect(201);
      const body = response.body as { access_token: string; user: User };

      expect(typeof body.access_token).toBe('string');
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe(credentials.email);
      expect(sent[0].text).toContain(
        'https://pulse.example.com/verify-email?token=',
      );
    });

    it('leaves the new account unverified', async () => {
      await signup().expect(201);

      expect(users[0].emailVerifiedAt).toBeNull();
    });

    it('puts the password on a PASSWORD identity, not on the user', async () => {
      await signup().expect(201);

      expect(JSON.stringify(users[0])).not.toContain('password');
      expect(identities).toHaveLength(1);
      expect(identities[0]).toMatchObject({
        userId: users[0].id,
        provider: AuthProvider.PASSWORD,
        providerUserId: null,
      });
      expect(identities[0].passwordHash).not.toBe(credentials.password);
    });

    it('never puts the verification timestamp or hash in the response', async () => {
      const response = await signup().expect(201);

      expect(JSON.stringify(response.body)).not.toContain('passwordHash');
      expect(JSON.stringify(response.body)).not.toContain(mailedToken());
    });
  });

  describe('POST /auth/verify-email', () => {
    it('confirms the address with the mailed token', async () => {
      await signup().expect(201);

      const response = await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: mailedToken() })
        .expect(200);

      expect((response.body as { message: string }).message).toContain(
        'confirmed',
      );
      expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('cannot confirm an address the account no longer has', async () => {
      await signup().expect(201);
      const linkForTheOldAddress = mailedToken();

      // The real path, not a poked row: UserService.update is what an admin
      // edit through PATCH /user/:id calls, and it clears email_verified_at.
      await app.get(UserService).update(users[0].id, {
        email: 'someone-else@example.com',
      });

      const response = await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: linkForTheOldAddress })
        .expect(400);

      // Without the address on the token this would confirm the NEW address
      // off a link that proves only the old one — which is the two-step
      // bypass of the whole feature.
      expect((response.body as { message: string }).message).toBe(
        INVALID_TOKEN,
      );
      expect(users[0].emailVerifiedAt).toBeNull();
    });

    it('is public — no access token needed, because the link comes from a mailbox', async () => {
      await signup().expect(201);

      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: mailedToken() })
        .expect(200);
    });

    it('answers the same 400 for unknown, expired and already-used', async () => {
      await signup().expect(201);
      const good = mailedToken();

      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: good })
        .expect(200);

      const used = await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: good })
        .expect(400);

      const unknown = await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: 'never-issued-at-all' })
        .expect(400);

      verificationTokens[0].expiresAt = new Date(Date.now() - 1_000);
      verificationTokens[0].usedAt = null;
      const expired = await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: good })
        .expect(400);

      const messages = [used, unknown, expired].map(
        (r) => (r.body as { message: string }).message,
      );
      expect(new Set(messages).size).toBe(1);
    });

    it('400s an empty or missing token from the global pipe', async () => {
      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: '' })
        .expect(400);

      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({})
        .expect(400);

      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: 'x', extra: 'nope' })
        .expect(400);
    });
  });

  describe('POST /auth/resend-verification', () => {
    /**
     * The route answers before the mail is dealt with, deliberately — see
     * resendTo — so the assertions have to wait for the work the *request* did
     * not wait for. Reaching for a timeout here instead would be a flaky test
     * dressed up as a passing one.
     */
    const delivered = () => app.get(EmailVerificationService).settled();

    it('sends another link for a pending address', async () => {
      await signup().expect(201);

      await request(app.getHttpServer())
        .post('/auth/resend-verification')
        .send({ email: credentials.email })
        .expect(200);
      await delivered();

      expect(sent).toHaveLength(2);
      expect(mailedToken(1)).not.toBe(mailedToken(0));
    });

    it('answers identically for an address with no account', async () => {
      await signup().expect(201);

      const known = await request(app.getHttpServer())
        .post('/auth/resend-verification')
        .send({ email: credentials.email })
        .expect(200);

      const unknown = await request(app.getHttpServer())
        .post('/auth/resend-verification')
        .send({ email: 'ghost@example.com' })
        .expect(200);
      await delivered();

      expect(known.body).toEqual(unknown.body);
      // ...and the unknown address really did not get mail.
      expect(sent).toHaveLength(2);
    });
  });

  describe('GET /profiles/me', () => {
    it('reports emailVerified false before, true after', async () => {
      const token = await tokenFor();
      const read = () =>
        request(app.getHttpServer())
          .get('/profiles/me')
          .set('Authorization', `Bearer ${token}`)
          .expect(200);

      const before = await read();
      expect((before.body as { emailVerified: boolean }).emailVerified).toBe(
        false,
      );

      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: mailedToken() })
        .expect(200);

      // The same access token, deliberately: the flag is read from the row, so
      // the nag clears immediately instead of 15 minutes later.
      const after = await read();
      expect((after.body as { emailVerified: boolean }).emailVerified).toBe(
        true,
      );
    });

    it('does not leak the user row it loaded to read the flag', async () => {
      const token = await tokenFor();

      const response = await request(app.getHttpServer())
        .get('/profiles/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const body = JSON.stringify(response.body);
      expect(body).not.toContain('passwordHash');
      expect(body).not.toContain('emailVerifiedAt');
      expect(response.body).not.toHaveProperty('user');
    });

    it('omits emailVerified from a lookup by username', async () => {
      const token = await tokenFor();

      const response = await request(app.getHttpServer())
        .get('/profiles/adi')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body).not.toHaveProperty('emailVerified');
    });
  });
});
