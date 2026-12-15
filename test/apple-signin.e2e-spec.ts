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
import { AppleAuthController } from './../src/auth/apple-auth.controller';
import { AppleAuthGuard } from './../src/auth/guards/apple-auth.guard';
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

const RELAY_EMAIL = 'abc123xyz@privaterelay.appleid.com';

/**
 * Everything the Apple callback does once Apple has spoken, with no Apple
 * account and no live OAuth: AppleAuthGuard is overridden, which is the seam
 * the named guard class exists for.
 *
 * Two things here that the Google suite cannot cover: the callback is a POST
 * (Apple's `response_mode=form_post`), and the private-relay rule.
 */
describe('Apple sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let users: User[];
  let identities: AuthIdentity[];
  let appleProfile: ExternalProfile;

  const CALLBACK = `/${API_VERSIONED_PREFIX}/auth/apple/callback`;

  beforeEach(async () => {
    users = [];
    identities = [];
    const profiles: Profile[] = [];
    const sessions: RefreshToken[] = [];
    let nextUserId = 1;
    let nextIdentityId = 1;
    let nextProfileId = 1;
    let nextSessionId = 1;

    appleProfile = {
      provider: AuthProvider.APPLE,
      providerUserId: 'apple-sub-123',
      email: 'adi@icloud.com',
      emailVerified: true,
      emailHostedByProvider: true,
      displayName: 'Adi Sabag',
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
      // The locked re-read the gate decides from, as in the Google suite.
      findOne: (entity: unknown, { where }: { where: Partial<User> }) =>
        Promise.resolve(
          entity === User
            ? (users.find((u) => match(u, where)) ?? null)
            : (profiles.find((row) => match(row, where)) ?? null),
        ),
      findOneBy: (_entity: unknown, where: Partial<Profile>) =>
        Promise.resolve(profiles.find((p) => match(p, where)) ?? null),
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

    /** Stands in for the whole OAuth exchange, including the id_token. */
    const fakeAppleGuard: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        const req = context
          .switchToHttp()
          .getRequest<{ user: ExternalProfile }>();
        req.user = appleProfile;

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
      controllers: [AppleAuthController, AuthController],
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
      .overrideGuard(AppleAuthGuard)
      .useValue(fakeAppleGuard)
      .compile();

    app = moduleFixture.createNestApplication();
    // Bootstrapped the way main.ts is, prefix and versioning included. Without
    // them every path here is unversioned, and the refresh cookie this suite
    // asserts on is scoped from the request path — so the assertion would be
    // testing the alias while claiming to test /api/v1.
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

  const callback = () => request(app.getHttpServer()).post(CALLBACK);

  const CLIENT_CALLBACK = 'https://pulse.example.com/auth/callback';

  const refusedWith = (response: request.Response, code: string) =>
    expect(response.headers.location).toBe(`${CLIENT_CALLBACK}?error=${code}`);

  const cookiesFrom = (res: request.Response): string[] => {
    const header = res.headers['set-cookie'];
    return Array.isArray(header) ? header : header ? [header] : [];
  };

  it('answers the callback on POST, because Apple form-posts it', async () => {
    await callback().expect(302);

    // And the GET a reader might assume is there isn't: the only GET route is
    // the one that starts the flow.
    await request(app.getHttpServer()).get(CALLBACK).expect(404);
  });

  describe('a first-time Apple user', () => {
    it('creates the account and redirects to the client', async () => {
      const response = await callback().expect(302);

      expect(response.headers.location).toBe(
        'https://pulse.example.com/auth/callback',
      );
      expect(users).toHaveLength(1);
      expect(users[0].email).toBe('adi@icloud.com');
    });

    it('sets the refresh cookie and NO access token in the URL', async () => {
      const response = await callback().expect(302);

      const cookie = cookiesFrom(response).find((c) =>
        c.startsWith('refresh_token='),
      );
      expect(cookie).toBeDefined();
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain(`Path=/${API_VERSIONED_PREFIX}/auth`);

      expect(response.headers.location).not.toContain('token');
      expect(response.headers.location).not.toContain('#');
    });

    it('has an APPLE identity and no password identity', async () => {
      await callback().expect(302);

      expect(identities).toHaveLength(1);
      expect(identities[0]).toMatchObject({
        provider: AuthProvider.APPLE,
        providerUserId: 'apple-sub-123',
        passwordHash: null,
      });
    });

    it('is already confirmed on an iCloud address, which Apple hosts', async () => {
      await callback().expect(302);

      expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('is NOT confirmed on an address Apple does not host', async () => {
      // Apple confirmed it once; that says nothing about who holds it today.
      appleProfile = {
        ...appleProfile,
        email: 'adi@example.com',
        emailHostedByProvider: false,
      };

      await callback().expect(302);

      expect(users[0].emailVerifiedAt).toBeNull();
    });

    it('signs the same person back in without a second account', async () => {
      await callback().expect(302);
      await callback().expect(302);

      expect(users).toHaveLength(1);
      expect(identities).toHaveLength(1);
    });
  });

  describe('a private relay address', () => {
    const signupWith = (email: string) =>
      request(app.getHttpServer())
        .post(`/${API_VERSIONED_PREFIX}/auth/signup`)
        .send({ email, password: 'password123' })
        .expect(201);

    beforeEach(() => {
      appleProfile = {
        ...appleProfile,
        email: RELAY_EMAIL,
        // What AppleStrategy says for a relay address: Apple's word for it
        // proves nothing about who owns an account sitting on it.
        emailHostedByProvider: false,
      };
    });

    it('creates an account on it like any other address', async () => {
      await callback().expect(302);

      expect(users).toHaveLength(1);
      expect(users[0].email).toBe(RELAY_EMAIL);
    });

    it('signs back in on the same relay, since it is stable per Service ID', async () => {
      await callback().expect(302);
      await callback().expect(302);

      expect(users).toHaveLength(1);
    });

    it('refuses to link onto an account that has a password', async () => {
      // Somebody signed up with the relay address, password and all. The relay
      // is not the person's own address, so it proves nothing about who owns
      // that account — and a confirmed one would otherwise sail through.
      await signupWith(RELAY_EMAIL);
      users[0].emailVerifiedAt = new Date();

      const response = await callback().expect(302);

      refusedWith(response, 'link_required');
      expect(
        identities.filter((i) => i.provider === AuthProvider.APPLE),
      ).toHaveLength(0);
    });
  });

  describe('linking to an existing password account', () => {
    const signupWith = (email: string) =>
      request(app.getHttpServer())
        .post(`/${API_VERSIONED_PREFIX}/auth/signup`)
        .send({ email, password: 'password123' })
        .expect(201);

    it('refuses when that account has NOT confirmed its address', async () => {
      await signupWith('adi@icloud.com');

      const response = await callback().expect(302);

      refusedWith(response, 'account_unconfirmed');
      expect(
        identities.filter((i) => i.provider === AuthProvider.APPLE),
      ).toHaveLength(0);
      expect(users).toHaveLength(1);
    });

    it('refuses when Apple does not host the address', async () => {
      appleProfile = {
        ...appleProfile,
        email: 'adi@example.com',
        emailHostedByProvider: false,
      };
      await signupWith('adi@example.com');
      users[0].emailVerifiedAt = new Date();

      const response = await callback().expect(302);

      refusedWith(response, 'link_required');
      expect(
        identities.filter((i) => i.provider === AuthProvider.APPLE),
      ).toHaveLength(0);
    });

    it('links when that account HAS confirmed its address', async () => {
      await signupWith('adi@icloud.com');
      users[0].emailVerifiedAt = new Date();

      await callback().expect(302);

      expect(users).toHaveLength(1);
      expect(
        identities.filter((i) => i.provider === AuthProvider.APPLE),
      ).toHaveLength(1);
      expect(
        identities.filter((i) => i.provider === AuthProvider.PASSWORD),
      ).toHaveLength(1);
    });
  });

  describe("Apple's own claim", () => {
    it('refuses when Apple says the address is unverified', async () => {
      appleProfile = { ...appleProfile, emailVerified: false };

      refusedWith(await callback().expect(302), 'provider_unverified');

      expect(users).toHaveLength(0);
    });

    it('refuses when Apple released no address', async () => {
      appleProfile = { ...appleProfile, email: null };

      refusedWith(await callback().expect(302), 'no_email');

      expect(users).toHaveLength(0);
    });
  });
});
