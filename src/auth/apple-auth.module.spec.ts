import { DynamicModule, Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { AuthModuleOptions } from '@nestjs/passport';
import { generateKeyPairSync } from 'crypto';
import { AppleAuthModule } from './apple-auth.module';
import { AppleAuthController } from './apple-auth.controller';
import { AppleStrategy } from './strategies/apple.strategy';
import * as dotenv from '../config/load-dotenv';
import { resetDotEnvForTests } from '../config/load-dotenv';

/**
 * Pins what lets this project run with no Apple account at all: the routes are
 * left unregistered rather than registered and broken. Apple needs four keys
 * instead of Google's two, so there are more ways to be half-configured.
 */
describe('AppleAuthModule.register', () => {
  const ORIGINAL = { ...process.env };

  const FULL = {
    APPLE_CLIENT_ID: 'com.example.pulse.web',
    APPLE_TEAM_ID: 'ABCDE12345',
    APPLE_KEY_ID: 'ABCD123456',
    APPLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n',
  };

  let log: jest.SpiedFunction<typeof Logger.log>;

  beforeEach(() => {
    log = jest.spyOn(Logger, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
    resetDotEnvForTests();
    jest.restoreAllMocks();
  });

  const register = (env: Record<string, string> = {}): DynamicModule => {
    for (const key of Object.keys(FULL)) delete process.env[key];
    Object.assign(process.env, env);

    return AppleAuthModule.register();
  };

  it('registers nothing when the keys are unset', () => {
    const module = register();

    // No controller means POST /auth/apple/callback 404s — the honest answer to
    // "is Apple sign-in available here?". Registered without a key it would be
    // a boot failure, because passport-apple cannot construct without one.
    expect(module.controllers).toBeUndefined();
    expect(module.providers).toBeUndefined();
  });

  it.each(Object.keys(FULL))('registers nothing without %s', (missing) => {
    const partial = { ...FULL };
    delete partial[missing as keyof typeof FULL];

    expect(register(partial).controllers).toBeUndefined();
  });

  it('registers the controller and the strategy when all four are set', () => {
    const module = register(FULL);

    expect(module.controllers).toContain(AppleAuthController);
    expect(module.providers).toContain(AppleStrategy);
  });

  it('imports AuthModule and a JwtModule', () => {
    // AuthModule for ExternalIdentityService, which the controller takes; the
    // JwtModule because the strategy decodes the id_token.
    expect(register(FULL).imports).toHaveLength(2);
  });

  it('loads .env before it looks, since @nestjs/config has not run yet', () => {
    const load = jest.spyOn(dotenv, 'loadDotEnvOnce');

    register();

    expect(load).toHaveBeenCalled();
  });

  /**
   * The test the Google module was missing: unconfigured, nothing is injected
   * and every dependency goes unchecked, so a real boot can fail on a graph the
   * whole suite called green.
   */
  it('compiles when it is configured, controller and all', async () => {
    const { privateKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const module = register({
      ...FULL,
      APPLE_PRIVATE_KEY: privateKey,
      APPLE_CALLBACK_URL:
        'https://pulse.example.com/api/v1/auth/apple/callback',
    });
    // The JWT strategies are real here, and passport-jwt refuses to construct
    // without a key. Nothing is signed or verified in this test.
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.JWT_REFRESH_SECRET = 'y'.repeat(32);

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        module,
      ],
    })
      // Deliberately narrow — only the database connection and passport's own
      // options object. A mocker that answered for everything would stand in
      // for ExternalIdentityService and pass whether or not the module imports
      // what it needs, which is the whole thing being tested.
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
      moduleRef.get(AppleAuthController, { strict: false }),
    ).toBeInstanceOf(AppleAuthController);
    expect(moduleRef.get(AppleStrategy, { strict: false })).toBeInstanceOf(
      AppleStrategy,
    );

    await moduleRef.close();
  });

  it('says so in the log when it skips, so a 404 is not a mystery', () => {
    register();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('not registered'),
      'AppleAuth',
    );
  });
});
