import { DynamicModule, Logger, Module } from '@nestjs/common';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleStrategy } from './strategies/google.strategy';
import { GoogleAuthGuard } from './guards/google-auth.guard';
import { AuthModule } from './auth.module';
import { loadDotEnvOnce } from '../config/load-dotenv';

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
 * there is no ConfigService to ask yet — which is also why it has to load
 * `.env` itself first; see `config/load-dotenv.ts`. `validateEnv` still governs
 * the values — this only asks whether they are present at all, and anything
 * malformed fails the boot a moment later with a better message than this
 * could give.
 *
 * **Registered from AppModule, not from AuthModule.** The controller needs
 * ExternalIdentityService, and a provider is only visible to a module that
 * imports the module exporting it — being *imported by* that module gives it
 * nothing. Registered inside AuthModule it therefore cannot import AuthModule
 * back without a cycle, and a configured boot died with "Nest can't resolve
 * dependencies of the GoogleAuthController". Unconfigured, nothing is injected
 * and the error never appeared, so the whole suite stayed green.
 */
@Module({})
export class GoogleAuthModule {
  static register(): DynamicModule {
    // Before `process.env` is worth reading. @nestjs/config has not run yet at
    // this point in the boot, so without this the credentials are invisible
    // unless the shell exported them — and the routes vanish silently.
    loadDotEnvOnce();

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
      // AuthModule exports ExternalIdentityService, which the controller takes.
      imports: [AuthModule],
      controllers: [GoogleAuthController],
      providers: [GoogleStrategy, GoogleAuthGuard],
    };
  }
}
