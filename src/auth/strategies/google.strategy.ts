import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { Strategy, Profile } from 'passport-google-oauth20';
import { AuthProvider } from '../enums/auth-provider.enum';
import { ExternalProfile } from '../external-identity.service';

/**
 * The OAuth dance with Google, and nothing else.
 *
 * It deliberately does no linking, no account creation and no session work: it
 * normalises what Google says into an ExternalProfile and hands it over. That
 * keeps every decision that matters — above all the "is our address confirmed"
 * gate — in one testable place that Apple's strategy will reuse unchanged.
 *
 * Constructed only when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set; see
 * GoogleAuthModule for why that is a registration decision rather than a check
 * in here. passport-google-oauth20 throws on an empty clientID, so a strategy
 * built without credentials would take the whole app down at boot.
 */
@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(config: ConfigService) {
    super({
      clientID: config.get<string>('GOOGLE_CLIENT_ID')!,
      clientSecret: config.get<string>('GOOGLE_CLIENT_SECRET')!,
      callbackURL: config.get<string>('GOOGLE_CALLBACK_URL')!,
      // Nothing beyond identity. Asking for more would mean a consent screen
      // listing permissions this app has no use for, and a refresh token we
      // would then be responsible for storing.
      scope: ['email', 'profile'],
    });
  }

  /**
   * Google's `sub` is the id, never the email. An address can move between
   * accounts; the subject cannot, so matching on the email would eventually
   * hand one person's account to another.
   */
  validate(
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
  ): ExternalProfile {
    const primary = profile.emails?.[0];

    return {
      provider: AuthProvider.GOOGLE,
      providerUserId: profile.id,
      email: primary?.value ?? null,
      // === true, not truthy, and not `?? true`. The value comes straight from
      // Google's email_verified claim (lib/profile/openid.js), so it is a JSON
      // boolean today — but an absent or unexpected claim must read as "not
      // verified". Defaulting it the other way reopens the exact takeover path
      // this feature exists to close, and failing closed only costs a refused
      // sign-in that someone will report.
      emailVerified: primary?.verified === true,
      displayName: profile.displayName ?? null,
    };
  }
}
