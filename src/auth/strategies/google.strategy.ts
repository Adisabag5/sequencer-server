import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { Strategy, Profile } from 'passport-google-oauth20';
import { AuthProvider } from '../enums/auth-provider.enum';
import { ExternalProfile } from '../external-identity.service';
import { CookieStateStore } from '../oauth-state.store';
import { NodeEnv } from '../../config/env.validation';

/**
 * The domains whose mailboxes Google itself hosts, and never reissues.
 *
 * Deliberately not "any account with an `hd` claim". A Workspace domain is
 * hosted by Google but owned by an organisation, which reassigns addresses when
 * people leave — the exact way a verified claim goes stale. Only for these two
 * is Google's `email_verified` a statement about who holds the mailbox today.
 */
const GOOGLE_HOSTED_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

export function isGoogleHostedAddress(email: string): boolean {
  const at = email.lastIndexOf('@');

  return at > 0 && GOOGLE_HOSTED_DOMAINS.has(email.slice(at + 1).toLowerCase());
}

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
    const callbackURL = config.get<string>('GOOGLE_CALLBACK_URL')!;

    super({
      clientID: config.get<string>('GOOGLE_CLIENT_ID')!,
      clientSecret: config.get<string>('GOOGLE_CLIENT_SECRET')!,
      callbackURL,
      // Nothing beyond identity. Asking for more would mean a consent screen
      // listing permissions this app has no use for, and a refresh token we
      // would then be responsible for storing.
      scope: ['email', 'profile'],
      // The `state` parameter, bound to this browser. Without it the callback
      // accepts any code anyone presents, so a crafted callback URL signs a
      // victim into the ATTACKER's account — and whatever they save there is
      // the attacker's to read. passport's own store needs express-session,
      // which this app deliberately does not have; the cookie is the same
      // guarantee without a session store.
      store: new CookieStateStore({
        provider: 'google',
        // Google redirects back with a top-level GET, which Lax allows.
        sameSite: 'lax',
        // Scoped to the callback and nothing else. Taken from the configured
        // URL rather than rebuilt, so it cannot drift from the path Google
        // actually returns to.
        path: new URL(callbackURL).pathname,
        secure: config.get<string>('NODE_ENV') === NodeEnv.Production,
      }),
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
    const email = primary?.value ?? null;

    return {
      provider: AuthProvider.GOOGLE,
      providerUserId: profile.id,
      email,
      // === true, not truthy, and not `?? true`. The value comes straight from
      // Google's email_verified claim (lib/profile/openid.js), so it is a JSON
      // boolean today — but an absent or unexpected claim must read as "not
      // verified". Defaulting it the other way reopens the exact takeover path
      // this feature exists to close, and failing closed only costs a refused
      // sign-in that someone will report.
      emailVerified: primary?.verified === true,
      // Fails closed the same way: no address is not a hosted address.
      emailHostedByProvider: email !== null && isGoogleHostedAddress(email),
      displayName: profile.displayName ?? null,
    };
  }
}
