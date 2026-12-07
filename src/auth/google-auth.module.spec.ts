import { DynamicModule, Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { AuthModuleOptions } from '@nestjs/passport';
import { GoogleAuthModule } from './google-auth.module';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleStrategy } from './strategies/google.strategy';
import * as dotenv from '../config/load-dotenv';
import { resetDotEnvForTests } from '../config/load-dotenv';

/**
 * Pins the one thing that lets this project run without Google credentials: the
 * routes are not registered, rather than registered and broken.
 */
describe('GoogleAuthModule.register', () => {
  const ORIGINAL = { ...process.env };

  let log: jest.SpiedFunction<typeof Logger.log>;

  beforeEach(() => {
    log = jest.spyOn(Logger, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
    resetDotEnvForTests();
    jest.restoreAllMocks();
  });

  const register = (): DynamicModule => GoogleAuthModule.register();

  it('loads .env before it looks, since @nestjs/config has not run yet', () => {
    // The ordering is the whole finding: at this point in the boot there is no
    // ConfigService, so credentials in .env are invisible unless something
    // reads the file first. Without this the routes vanish and nothing says so.
    const load = jest.spyOn(dotenv, 'loadDotEnvOnce');

    register();

    expect(load).toHaveBeenCalled();
  });

  it('registers nothing when the credentials are unset', () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;

    const module = register();

    // No controller means /auth/google 404s, which is the honest answer to
    // "is Google sign-in available here?". A registered route with no
    // credentials would be a 500, and GoogleStrategy would not even construct.
    expect(module.controllers).toBeUndefined();
    expect(module.providers).toBeUndefined();
  });

  it('registers nothing when only one of the two is set', () => {
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    delete process.env.GOOGLE_CLIENT_SECRET;

    expect(register().controllers).toBeUndefined();
  });

  it('registers the controller and the strategy when both are set', () => {
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';

    const module = register();

    expect(module.controllers).toContain(GoogleAuthController);
    expect(module.providers).toContain(GoogleStrategy);
  });

  /**
   * The reason this test exists: registering nothing is the path the whole
   * suite used to take, so every dependency the controller needs went
   * unchecked. Configured, it has to actually construct.
   */
  it('compiles when it is configured, controller and all', async () => {
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_CALLBACK_URL =
      'http://localhost:3000/api/v1/auth/google/callback';
    // The JWT strategies are real here, and passport-jwt refuses to construct
    // without a key. Nothing is signed or verified in this test.
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.JWT_REFRESH_SECRET = 'y'.repeat(32);

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        GoogleAuthModule.register(),
      ],
    })
      // Everything below AuthModule — the repositories and the connection they
      // come from — is stubbed. What is under test is whether the graph
      // resolves at all, not what it does once it has.
      // Deliberately narrow: only the two tokens that stand for
      // infrastructure this test has no business building — the database
      // connection, and passport's own options object. Anything else must
      // resolve for real, because a mocker that answers for everything would
      // have happily stood in for ExternalIdentityService and passed while the
      // app failed to boot. That is the bug this test is here to catch.
      .useMocker((token) => {
        if (token === getDataSourceToken()) {
          return {
            entityMetadatas: [],
            options: { type: 'mysql' },
            getRepository: () => ({}),
          };
        }

        if (token === AuthModuleOptions) return {};

        return undefined;
      })
      .compile();

    expect(
      moduleRef.get(GoogleAuthController, { strict: false }),
    ).toBeInstanceOf(GoogleAuthController);
    expect(moduleRef.get(GoogleStrategy, { strict: false })).toBeInstanceOf(
      GoogleStrategy,
    );

    await moduleRef.close();
  });

  it('says so in the log when it skips, so a 404 is not a mystery', () => {
    delete process.env.GOOGLE_CLIENT_ID;

    register();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('not registered'),
      'GoogleAuth',
    );
  });
});
