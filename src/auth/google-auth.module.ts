import { DynamicModule, Logger, Module } from '@nestjs/common';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleStrategy } from './strategies/google.strategy';
import { GoogleAuthGuard } from './guards/google-auth.guard';

/**
 * Registers the Google routes, or doesn't.
 *
 * A dynamic module rather than a check inside the strategy, because the
 * decision has to be made *before* anything is constructed:
 * passport-google-oauth20 throws on an empty clientID, so a GoogleStrategy
 * built without credentials would fail the whole boot. Unconfigured, the
 * controller is not registered either, so the routes 404 instead of 500 —
 * which is the honest answer to "is Google sign-in available here?".
 *
 * That means every dev machine and both test suites run untouched, with no
 * credentials and no network, which is the same bargain MailService makes.
 *
 * It reads `process.env` directly, which is otherwise against the rules here.
 * It has to: module registration happens while the injector is being built, so
 * there is no ConfigService to ask yet. `validateEnv` still governs the values
 * — this only asks whether they are present at all, and anything malformed
 * fails the boot a moment later with a better message than this could give.
 */
@Module({})
export class GoogleAuthModule {
  static register(): DynamicModule {
    const configured = Boolean(
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
    );

    if (!configured) {
      // Said once, at boot, because the alternative is someone debugging a 404
      // on a route that was never meant to exist in this environment.
      Logger.log(
        'GOOGLE_CLIENT_ID/SECRET unset — /auth/google is not registered',
        'GoogleAuth',
      );

      return { module: GoogleAuthModule };
    }

    return {
      module: GoogleAuthModule,
      controllers: [GoogleAuthController],
      providers: [GoogleStrategy, GoogleAuthGuard],
    };
  }
}
