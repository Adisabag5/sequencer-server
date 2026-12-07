import { Test, TestingModule } from '@nestjs/testing';
import {
  ClassSerializerInterceptor,
  INestApplication,
  ValidationPipe,
  VersioningType,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuthController } from './../src/auth/auth.controller';
import { AuthService } from './../src/auth/auth.service';
import { JwtStrategy } from './../src/auth/strategies/jwt.strategy';
import { JwtRefreshStrategy } from './../src/auth/strategies/jwt-refresh.strategy';
import { JwtAuthGuard } from './../src/auth/guards/jwt-auth.guard';
import { RefreshToken } from './../src/auth/entities/refresh-token';
import { UserController } from './../src/user/user.controller';
import { UserService } from './../src/user/user.service';
import { User } from './../src/user/entities/user.entity';
import { Role } from './../src/auth/enums/roles.enum';
import { DataSource } from 'typeorm';
import { ProfileService } from './../src/profile/profile.service';
import { Profile } from './../src/profile/entities/profile.entity';
import {
  API_PREFIX,
  API_VERSION,
  API_VERSIONED_PREFIX,
} from './../src/config/api-prefix';
import { EmailVerificationService } from './../src/auth/email-verification.service';
import { AuthIdentity } from './../src/auth/entities/auth-identity';

/** The versioned auth prefix every request below goes through. */
const AUTH = `/${API_VERSIONED_PREFIX}/auth`;
/** The versioned API root, for the non-auth routes this suite also touches. */
const API = `/${API_VERSIONED_PREFIX}`;
/** The unversioned alias the deployed client still calls. */
const LEGACY_AUTH = `/${API_PREFIX}/auth`;

const ACCESS_SECRET = 'access-secret-at-least-32-characters!!!';
const REFRESH_SECRET = 'refresh-secret-at-least-32-characters!!';

const TEST_CONFIG: Record<string, string> = {
  JWT_SECRET: ACCESS_SECRET,
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_SECRET: REFRESH_SECRET,
  JWT_REFRESH_EXPIRES_IN: '7d',
  NODE_ENV: 'test',
};

function createFakes() {
  const users: User[] = [];
  const sessions: RefreshToken[] = [];
  const profiles: Profile[] = [];
  const identities: AuthIdentity[] = [];
  let nextUserId = 1;
  let nextSessionId = 1;
  let nextProfileId = 1;
  let nextIdentityId = 1;

  const match = <T extends object>(row: T, where: Partial<T>) =>
    Object.entries(where).every(
      ([key, value]) => row[key as keyof T] === value,
    );

  const userRepo = {
    find: () => Promise.resolve(users),
    findAndCount: ({ skip = 0, take = 20 }: { skip?: number; take?: number }) =>
      Promise.resolve([users.slice(skip, skip + take), users.length]),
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
    delete: (id: string) => {
      const i = users.findIndex((u) => u.id === id);
      if (i === -1) return Promise.resolve({ affected: 0 });
      users.splice(i, 1);
      return Promise.resolve({ affected: 1 });
    },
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
    findOne: ({ where }: { where: Partial<RefreshToken> }) => {
      const row = sessions.find((s) => match(s, where)) ?? null;
      if (row) row.user = users.find((u) => u.id === row.userId)!;
      return Promise.resolve(row);
    },
    findOneBy: (where: Partial<RefreshToken>) =>
      Promise.resolve(sessions.find((s) => match(s, where)) ?? null),
    update: (where: { userId: string }, patch: Partial<RefreshToken>) => {
      sessions
        .filter((s) => s.userId === where.userId && s.revokedAt === null)
        .forEach((s) => Object.assign(s, patch));
      return Promise.resolve({ affected: sessions.length });
    },
    delete: () => Promise.resolve({ affected: 0 }),
  };

  const profileRepo = {
    findOneBy: (where: Partial<Profile>) =>
      Promise.resolve(profiles.find((p) => match(p, where)) ?? null),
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

  // UserService.create() runs inside a transaction; this stands in for the
  // EntityManager it hands to ProfileService and the identity
  const manager = {
    findOneBy: (_entity: unknown, where: Partial<Profile>) =>
      Promise.resolve(profiles.find((p) => match(p, where)) ?? null),
    // Dispatch on the entity class: three different rows come through here.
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
  };

  const dataSource = {
    transaction: (cb: (m: unknown) => unknown) => cb(manager),
  };

  return {
    userRepo,
    refreshRepo,
    profileRepo,
    identityRepo,
    dataSource,
    sessions,
    profiles,
    identities,
    users,
  };
}

describe('Auth + refresh (e2e)', () => {
  let app: INestApplication<App>;
  let fakes: ReturnType<typeof createFakes>;

  const credentials = { email: 'adi@example.com', password: 'password123' };

  beforeEach(async () => {
    fakes = createFakes();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: ACCESS_SECRET,
          signOptions: { expiresIn: '15m' },
        }),
      ],
      controllers: [AuthController, UserController],
      providers: [
        AuthService,
        UserService,
        JwtStrategy,
        JwtRefreshStrategy,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => TEST_CONFIG[key] },
        },
        { provide: getRepositoryToken(User), useValue: fakes.userRepo },
        { provide: getRepositoryToken(Profile), useValue: fakes.profileRepo },
        ProfileService,
        { provide: DataSource, useValue: fakes.dataSource },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: fakes.refreshRepo,
        },
        {
          provide: getRepositoryToken(AuthIdentity),
          useValue: fakes.identityRepo,
        },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        // Stubbed here on purpose: this suite is about sessions, and the
        // verification flow has its own (email-verification.e2e-spec.ts).
        {
          provide: EmailVerificationService,
          useValue: {
            sendTo: () => Promise.resolve(),
            verify: () => Promise.resolve({ message: 'ok' }),
            resendTo: () => Promise.resolve({ message: 'ok' }),
          },
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Like main.ts: the prefix, then versioning. This suite used to run
    // without either, which meant the cookie's Path was never exercised
    // against a real request path — the one thing it is decided from.
    app.setGlobalPrefix(API_PREFIX);
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: [API_VERSION, VERSION_NEUTRAL],
    });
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

  const cookiesFrom = (res: request.Response): string[] => {
    const header = res.headers['set-cookie'];
    return Array.isArray(header) ? header : header ? [header] : [];
  };
  const refreshCookie = (res: request.Response): string =>
    cookiesFrom(res)
      .find((c) => c.startsWith('refresh_token='))!
      .split(';')[0];

  const signup = () =>
    request(app.getHttpServer()).post(`${AUTH}/signup`).send(credentials);
  const signin = () =>
    request(app.getHttpServer()).post(`${AUTH}/signin`).send(credentials);

  describe('signup / signin', () => {
    it('returns an access token in the body and the refresh token as an httpOnly cookie', async () => {
      const response = await signup().expect(201);
      const body = response.body as { access_token: string; user: User };

      expect(typeof body.access_token).toBe('string');
      expect(body.user.role).toBe(Role.USER);
      expect(JSON.stringify(body)).not.toContain('passwordHash');

      const cookie = cookiesFrom(response).find((c) =>
        c.startsWith('refresh_token='),
      );
      expect(cookie).toBeDefined();
      expect(cookie).toContain('HttpOnly');
      // Derived, not spelled out: the cookie's Path tracks the API version,
      // and a cookie on the wrong path is sent on no request at all.
      expect(cookie).toContain(`Path=/${API_VERSIONED_PREFIX}/auth`);
      expect(JSON.stringify(body)).not.toContain('refresh_token');
    });

    it('creates the profile alongside the user', async () => {
      await signup().expect(201);

      expect(fakes.profiles).toHaveLength(1);
      expect(fakes.profiles[0].username).toBe('adi');
      expect(fakes.profiles[0].userId).toBe('1');
    });

    it('rejects a duplicate email with 409', async () => {
      await signup().expect(201);
      await signup().expect(409);
    });

    it('refuses a client-supplied role', () => {
      return request(app.getHttpServer())
        .post(`${AUTH}/signup`)
        .send({ ...credentials, role: Role.ADMIN })
        .expect(400);
    });

    it('answers 401 identically for a wrong password and an unknown email', async () => {
      await signup().expect(201);

      const wrongPassword = await request(app.getHttpServer())
        .post(`${AUTH}/signin`)
        .send({ ...credentials, password: 'nope-wrong' })
        .expect(401);
      const unknownEmail = await request(app.getHttpServer())
        .post(`${AUTH}/signin`)
        .send({ email: 'ghost@example.com', password: credentials.password })
        .expect(401);

      expect(wrongPassword.body).toEqual(unknownEmail.body);
    });
  });

  /**
   * Versioning left every route answering on its unversioned alias too, so a
   * Pulse tab open across the deploy keeps working. A cookie's Path, though, is
   * matched by prefix against the request path and knows nothing about
   * aliases: pinned to /api/v1/auth it is sent on NOTHING a client calling
   * /api/auth/* requests, and that client's refresh then looks like a dead
   * session rather than a misplaced cookie.
   */
  describe('a client still on the unversioned alias', () => {
    /** The Path attribute of a whole Set-Cookie header. */
    const pathOf = (setCookie: string): string =>
      setCookie
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('Path='))!
        .slice('Path='.length);

    const refreshSetCookie = (res: request.Response): string =>
      cookiesFrom(res).find((c) => c.startsWith('refresh_token='))!;

    const signupLegacy = () =>
      request(app.getHttpServer())
        .post(`${LEGACY_AUTH}/signup`)
        .send(credentials);

    it('gets a cookie scoped to the path it actually calls', async () => {
      const response = await signupLegacy().expect(201);

      expect(pathOf(refreshSetCookie(response))).toBe(LEGACY_AUTH);
    });

    it('can refresh with it, and the rotation stays on that path', async () => {
      const first = await signupLegacy().expect(201);

      const refreshed = await request(app.getHttpServer())
        .post(`${LEGACY_AUTH}/refresh`)
        .set('Cookie', refreshCookie(first))
        .expect(200);

      expect(
        typeof (refreshed.body as { access_token: string }).access_token,
      ).toBe('string');
      // The rotated cookie has to land where the old one was, or the NEXT
      // refresh is the one that arrives empty.
      expect(pathOf(refreshSetCookie(refreshed))).toBe(LEGACY_AUTH);
    });

    it('can sign out, and the cookie is cleared at both paths', async () => {
      const first = await signupLegacy().expect(201);

      const response = await request(app.getHttpServer())
        .post(`${LEGACY_AUTH}/signout`)
        .set('Cookie', refreshCookie(first))
        .expect(200);

      const cleared = cookiesFrom(response).filter((c) =>
        c.startsWith('refresh_token=;'),
      );
      // Both, because a session may have been started on either path: leaving
      // one behind leaves a cookie naming a revoked token, and every refresh
      // 401s until it expires on its own.
      expect(cleared.map(pathOf).sort()).toEqual([LEGACY_AUTH, AUTH].sort());
    });

    it('keeps the two paths as separate sessions, each revocable alone', async () => {
      const onLegacy = await signupLegacy().expect(201);
      const onVersioned = await request(app.getHttpServer())
        .post(`${AUTH}/signin`)
        .send(credentials)
        .expect(200);

      await request(app.getHttpServer())
        .post(`${LEGACY_AUTH}/signout`)
        .set('Cookie', refreshCookie(onLegacy))
        .expect(200);

      // Signing out of one does not touch the other — the same promise
      // signout makes everywhere else.
      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', refreshCookie(onVersioned))
        .expect(200);
    });
  });

  describe('POST /auth/refresh', () => {
    it('exchanges the cookie for a new access token', async () => {
      const first = await signup().expect(201);

      const refreshed = await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', refreshCookie(first))
        .expect(200);

      const body = refreshed.body as { access_token: string };
      expect(body.access_token.split('.')).toHaveLength(3);
      expect(refreshCookie(refreshed)).not.toBe(refreshCookie(first));
    });

    it('401s with no cookie at all', () => {
      return request(app.getHttpServer()).post(`${AUTH}/refresh`).expect(401);
    });

    it('401s for a token signed with the ACCESS secret', async () => {
      const response = await signup().expect(201);
      const { access_token } = response.body as { access_token: string };

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', `refresh_token=${access_token}`)
        .expect(401);
    });

    it('kills every session when a rotated token is replayed', async () => {
      const first = await signup().expect(201);
      const stale = refreshCookie(first);

      const rotated = await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', stale)
        .expect(200);
      const current = refreshCookie(rotated);

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', stale)
        .expect(401);

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', current)
        .expect(401);
    });
  });

  describe('POST /auth/signout', () => {
    it('revokes the session, so its cookie can no longer refresh', async () => {
      const session = await signup().expect(201);
      const cookie = refreshCookie(session);

      await request(app.getHttpServer())
        .post(`${AUTH}/signout`)
        .set('Cookie', cookie)
        .expect(200);

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', cookie)
        .expect(401);
    });

    it('leaves other devices signed in', async () => {
      const phone = await signup().expect(201);
      const laptop = await signin().expect(200);

      await request(app.getHttpServer())
        .post(`${AUTH}/signout`)
        .set('Cookie', refreshCookie(phone))
        .expect(200);

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', refreshCookie(laptop))
        .expect(200);
    });

    it('a stale client retrying after signout does NOT kill other devices', async () => {
      const phone = await signup().expect(201);
      const laptop = await signin().expect(200);

      await request(app.getHttpServer())
        .post(`${AUTH}/signout`)
        .set('Cookie', refreshCookie(phone))
        .expect(200);

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', refreshCookie(phone))
        .expect(401);

      await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', refreshCookie(laptop))
        .expect(200);
    });

    it('clears the cookie in the response', async () => {
      const session = await signup().expect(201);

      const response = await request(app.getHttpServer())
        .post(`${AUTH}/signout`)
        .set('Cookie', refreshCookie(session))
        .expect(200);

      const cleared = cookiesFrom(response).find((c) =>
        c.startsWith('refresh_token='),
      );
      expect(cleared).toContain('refresh_token=;');
    });

    it('401s without a cookie', () => {
      return request(app.getHttpServer()).post(`${AUTH}/signout`).expect(401);
    });
  });

  describe('the access token still guards the API', () => {
    /** Promote the signed-up account; the role reaches a token only on the next issue. */
    const promoteToAdmin = () => {
      fakes.users[0].role = Role.ADMIN;
    };

    it('blocks without a token, refuses a non-admin, allows an admin', async () => {
      await request(app.getHttpServer()).get(`${API}/user`).expect(401);

      const response = await signup().expect(201);
      const { access_token } = response.body as { access_token: string };

      // 403, not 200: /user is administrative CRUD, and listing it would hand
      // any signed-in person every account's email address.
      await request(app.getHttpServer())
        .get(`${API}/user`)
        .set('Authorization', `Bearer ${access_token}`)
        .expect(403);

      promoteToAdmin();
      const admin = await signin().expect(200);
      const adminToken = (admin.body as { access_token: string }).access_token;

      await request(app.getHttpServer())
        .get(`${API}/user`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
    });

    it('refuses one account editing another', async () => {
      // The regression this controller was locked down for: PATCH took the id
      // from the URL and never compared it to the caller, and update() re-hashes
      // `password` — so this request used to be account takeover, not tampering.
      const victim = await signup().expect(201);
      const victimId = (victim.body as { user: { id: string } }).user.id;

      const attacker = await request(app.getHttpServer())
        .post(`${AUTH}/signup`)
        .send({ email: 'attacker@example.com', password: 'password123' })
        .expect(201);
      const token = (attacker.body as { access_token: string }).access_token;

      await request(app.getHttpServer())
        .patch(`${API}/user/${victimId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ password: 'owned-by-the-attacker' })
        .expect(403);
    });

    it('accepts the access token issued by a refresh', async () => {
      const first = await signup().expect(201);
      promoteToAdmin();

      // refresh re-reads the user, so the new token carries the new role
      const refreshed = await request(app.getHttpServer())
        .post(`${AUTH}/refresh`)
        .set('Cookie', refreshCookie(first))
        .expect(200);
      const { access_token } = refreshed.body as { access_token: string };

      await request(app.getHttpServer())
        .get(`${API}/user`)
        .set('Authorization', `Bearer ${access_token}`)
        .expect(200);
    });
  });
});
