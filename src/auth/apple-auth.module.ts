import { DynamicModule, Logger, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AppleAuthController } from './apple-auth.controller';
import { AppleStrategy } from './strategies/apple.strategy';
import { AppleAuthGuard } from './guards/apple-auth.guard';

/**
 * Registers the Apple routes, or doesn't — the same bargain GoogleAuthModule
 * makes, and for the same reason: `passport-apple` cannot be constructed
 * without a key, so this has to be decided before anything is instantiated.
 *
 * Apple has four keys rather than two, and all of them are needed to sign the
 * client secret. APPLE_CLIENT_ID alone decides registration and `validateEnv`
 * then requires the rest, so a half-configured Apple fails the boot with a
 * message that names the missing key instead of registering a route that 500s.
 *
 * JwtModule.register({}) with no secret is deliberate: the strategy only ever
 * *decodes* Apple's id_token, and decoding needs no key. Giving it one would
 * suggest this module verifies something it does not.
 */
@Module({})
export class AppleAuthModule {
  static register(): DynamicModule {
    const configured = Boolean(
      process.env.APPLE_CLIENT_ID &&
      process.env.APPLE_TEAM_ID &&
      process.env.APPLE_KEY_ID &&
      process.env.APPLE_PRIVATE_KEY,
    );

    if (!configured) {
      Logger.log('APPLE_* unset — /auth/apple is not registered', 'AppleAuth');

      return { module: AppleAuthModule };
    }

    return {
      module: AppleAuthModule,
      imports: [JwtModule.register({})],
      controllers: [AppleAuthController],
      providers: [AppleStrategy, AppleAuthGuard],
    };
  }
}
