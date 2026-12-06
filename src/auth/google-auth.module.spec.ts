import { DynamicModule, Logger } from '@nestjs/common';
import { GoogleAuthModule } from './google-auth.module';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleStrategy } from './strategies/google.strategy';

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
    jest.restoreAllMocks();
  });

  const register = (): DynamicModule => GoogleAuthModule.register();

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

  it('says so in the log when it skips, so a 404 is not a mystery', () => {
    delete process.env.GOOGLE_CLIENT_ID;

    register();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('not registered'),
      'GoogleAuth',
    );
  });
});
