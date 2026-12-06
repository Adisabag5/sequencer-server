import { DynamicModule, Logger } from '@nestjs/common';
import { AppleAuthModule } from './apple-auth.module';
import { AppleAuthController } from './apple-auth.controller';
import { AppleStrategy } from './strategies/apple.strategy';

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

  it('imports a JwtModule, since the strategy decodes the id_token', () => {
    expect(register(FULL).imports).toHaveLength(1);
  });

  it('says so in the log when it skips, so a 404 is not a mystery', () => {
    register();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('not registered'),
      'AppleAuth',
    );
  });
});
