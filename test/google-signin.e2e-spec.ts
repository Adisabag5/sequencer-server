import { Test, TestingModule } from '@nestjs/testing';
import {
  CanActivate,
  ClassSerializerInterceptor,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
  VersioningType,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { GoogleAuthController } from './../src/auth/google-auth.controller';
import { GoogleAuthGuard } from './../src/auth/guards/google-auth.guard';
import { OAUTH_REFRESH_PATH_COOKIE } from './../src/auth/cookies';
import { AuthController } from './../src/auth/auth.controller';
import { AuthService } from './../src/auth/auth.service';
import { EmailVerificationService } from './../src/auth/email-verification.service';
import {
  ExternalIdentityService,
  ExternalProfile,
} from './../src/auth/external-identity.service';
import { AuthIdentity } from './../src/auth/entities/auth-identity';
import { AuthProvider } from './../src/auth/enums/auth-provider.enum';
import { RefreshToken } from './../src/auth/entities/refresh-token';
import { JwtAuthGuard } from './../src/auth/guards/jwt-auth.guard';
import { JwtStrategy } from './../src/auth/strategies/jwt.strategy';
import { UserService } from './../src/user/user.service';
import { User } from './../src/user/entities/user.entity';
import { ProfileService } from './../src/profile/profile.service';
import { Profile } from './../src/profile/entities/profile.entity';
import {
  API_PREFIX,
  API_VERSION,
  API_VERSIONED_PREFIX,
} from './../src/config/api-prefix';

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
 * Everything the callback does once Google has spoken, with no live OAuth.
 *
 * The strategy is stubbed out by overriding GoogleAuthGuard — exactly the seam
 * the named guard exists for. What is NOT stubbed is the part worth testing:
 * the linking rules, the account creation and the cookie.
 */
describe('Google sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let users: User[];
  let identities: AuthIdentity[];
  let googleProfile: ExternalProfile;

  const CALLBACK = `/${API_VERSIONED_PREFIX}/auth/google/callback`;

  beforeEach(async () => {
    users = [];
    identities = [];
    const profiles: Profile[] = [];
    const sessions: RefreshToken[] = [];
    let nextUserId = 1;
    let nextIdentityId = 1;
    let nextProfileId = 1;
    let nextSessionId = 1;

    googleProfile = {
      provider: AuthProvider.GOOGLE,
      providerUserId: 'google-sub-123',
      email: 'adi@example.com',
      emailVerified: true,
      displayName: 'Adi',
    };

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
      update: () => Promise.resolve({ affected: 1 }),
    };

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

    const profileRepo = {
      findOneBy: (where: Partial<Profile>) =>
        Promise.resolve(profiles.find((p) => match(p, where)) ?? null),
      findOne: ({ where }: { where: Partial<Profile> }) =>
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
      // The locked re-read the gate decides from. A fake cannot model
      // `FOR UPDATE`; what it can model is that the decision comes from the
      // row and not from the match that found it.
      findOne: (entity: unknown, { where }: { where: Partial<User> }) =>
        Promise.resolve(
          entity === User
            ? (users.find((u) => match(u, where)) ?? null)
            : (profiles.find((row) => match(row, where)) ?? null),
        ),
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

    /** Stands in for the whole OAuth exchange. */
    const fakeGoogleGuard: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        const req = context
          .switchToHttp()
          .getRequest<{ user: ExternalProfile }>();
        req.user = googleProfile;

        return true;
      },
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: ACCESS_SECRET,
          signOptions: { expiresIn: '15m' },
        }),
      ],
      controllers: [GoogleAuthController, AuthController],
      providers: [
        ExternalIdentityService,
        AuthService,
        UserService,
        ProfileService,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => TEST_CONFIG[key] },
        },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(AuthIdentity), useValue: identityRepo },
        { provide: getRepositoryToken(Profile), useValue: profileRepo },
        { provide: getRepositoryToken(RefreshToken), useValue: refreshRepo },
        {
          provide: DataSource,
          useValue: {
            transaction: (cb: (m: unknown) => unknown) => cb(manager),
          },
        },
        {
          provide: EmailVerificationService,
          useValue: { sendTo: () => Promise.resolve() },
        },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    })
      .overrideGuard(GoogleAuthGuard)
      .useValue(fakeGoogleGuard)
      .compile();

    app = moduleFixture.createNestApplication();
    // Like main.ts, so the refresh cookie's Path is decided from a real
    // request path rather than from a route with no prefix on it.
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

  const callback = () => request(app.getHttpServer()).get(CALLBACK);

  const cookiesFrom = (res: request.Response): string[] => {
    const header = res.headers['set-cookie'];
    return Array.isArray(header) ? header : header ? [header] : [];
  };

  /**
   * The cookie's Path has to match the API base the *client* calls, and a
   * callback's own path is whatever is registered in Google's console. With
   * the documented callback under /api/v1 and the deployed Pulse refreshing at
   * /api/auth/refresh, a cookie pinned to /api/v1/auth is sent on nothing that
   * client ever requests: the sign-in works and the very next page load reads
   * as a dead session. So the base is recorded when the sign-in starts and
   * carried here — see OAUTH_REFRESH_PATH_COOKIE.
   *
   * The guard is stubbed in this suite, so the breadcrumb is set by hand; the
   * guard's own spec covers writing it.
   */
  describe('the refresh cookie s path', () => {
    const refreshCookieFrom = (res: request.Response): string =>
      cookiesFrom(res).find((c) => c.startsWith('refresh_token='))!;

    it('follows the base the sign-in started on, not the callback', async () => {
      const response = await callback()
        .set('Cookie', `${OAUTH_REFRESH_PATH_COOKIE}=/${API_PREFIX}/auth`)
        .expect(302);

      expect(refreshCookieFrom(response)).toContain(`Path=/${API_PREFIX}/auth`);
    });

    it('falls back to the callback s own path with nothing recorded', async () => {
      const response = await callback().expect(302);

      expect(refreshCookieFrom(response)).toContain(
        `Path=/${API_VERSIONED_PREFIX}/auth`,
      );
    });

    it('ignores a path that is not one the server ever issues', async () => {
      // It arrives in a cookie, and a Path taken from whatever a client sent
      // is a refresh cookie written wherever that client liked.
      const response = await callback()
        .set('Cookie', `${OAUTH_REFRESH_PATH_COOKIE}=/`)
        .expect(302);

      expect(refreshCookieFrom(response)).toContain(
        `Path=/${API_VERSIONED_PREFIX}/auth`,
      );
    });

    it('clears the breadcrumb once it has been used', async () => {
      const response = await callback()
        .set('Cookie', `${OAUTH_REFRESH_PATH_COOKIE}=/${API_PREFIX}/auth`)
        .expect(302);

      const cleared = cookiesFrom(response).find((c) =>
        c.startsWith(`${OAUTH_REFRESH_PATH_COOKIE}=;`),
      );
      expect(cleared).toBeDefined();
    });
  });

  describe('a first-time Google user', () => {
    it('creates the account and redirects to the client', async () => {
      const response = await callback().expect(302);

      expect(response.headers.location).toBe(
        'https://pulse.example.com/auth/callback',
      );
      expect(users).toHaveLength(1);
      expect(users[0].email).toBe('adi@example.com');
    });

    it('sets the refresh cookie and NO access token in the URL', async () => {
      const response = await callback().expect(302);

      const cookie = cookiesFrom(response).find((c) =>
        c.startsWith('refresh_token='),
      );
      expect(cookie).toBeDefined();
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain(`Path=/${API_VERSIONED_PREFIX}/auth`);

      // The whole reason the callback redirects bare: a token in the URL lands
      // in history, the Referer header and any log in between.
      expect(response.headers.location).not.toContain('token');
      expect(response.headers.location).not.toContain('#');
    });

    it('has a GOOGLE identity and no password identity', async () => {
      await callback().expect(302);

      expect(identities).toHaveLength(1);
      expect(identities[0]).toMatchObject({
        provider: AuthProvider.GOOGLE,
        providerUserId: 'google-sub-123',
        passwordHash: null,
      });
    });

    it('is already confirmed, because Google confirmed it', async () => {
      await callback().expect(302);

      expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('signs the same person back in without creating a second account', async () => {
      await callback().expect(302);
      await callback().expect(302);

      expect(users).toHaveLength(1);
      expect(identities).toHaveLength(1);
    });
  });

  describe('linking to an existing password account', () => {
    const signupWith = (email: string) =>
      request(app.getHttpServer())
        .post(`/${API_VERSIONED_PREFIX}/auth/signup`)
        .send({ email, password: 'password123' })
        .expect(201);

    it('409s when that account has NOT confirmed its address', async () => {
      await signupWith('adi@example.com');

      const response = await callback().expect(409);

      expect((response.body as { message: string }).message).toContain(
        'has not been confirmed',
      );
      // Nothing linked: this is the account-takeover path, refused.
      expect(
        identities.filter((i) => i.provider === AuthProvider.GOOGLE),
      ).toHaveLength(0);
      expect(users).toHaveLength(1);
    });

    it('links when that account HAS confirmed its address', async () => {
      await signupWith('adi@example.com');
      users[0].emailVerifiedAt = new Date();

      await callback().expect(302);

      expect(users).toHaveLength(1);
      expect(
        identities.filter((i) => i.provider === AuthProvider.GOOGLE),
      ).toHaveLength(1);
      expect(
        identities.filter((i) => i.provider === AuthProvider.PASSWORD),
      ).toHaveLength(1);
    });
  });

  describe("the provider's own claim", () => {
    it('401s when Google says the address is unverified', async () => {
      googleProfile = { ...googleProfile, emailVerified: false };

      await callback().expect(401);

      expect(users).toHaveLength(0);
    });

    it('401s when Google released no address', async () => {
      googleProfile = { ...googleProfile, email: null };

      await callback().expect(401);

      expect(users).toHaveLength(0);
    });
  });
});
