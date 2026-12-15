import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import {
  Strategy,
  type AppleAuthorizationParams,
  type Profile,
} from 'passport-apple';
import type { Request } from 'express';
import { JwtService } from '@nestjs/jwt';
import { AuthProvider } from '../enums/auth-provider.enum';
import { ExternalProfile } from '../external-identity.service';
import { CookieStateStore } from '../oauth-state.store';

/** The claims this app reads out of Apple's id_token. */
interface AppleIdToken {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  exp?: number;
  email?: string;
  email_verified?: boolean | string;
  is_private_email?: boolean | string;
}

/**
 * What this app is willing to read out of Apple's `user` form field, which
 * arrives only on the FIRST authorization.
 *
 * **The name, and nothing else.** The field is part of the POST body that the
 * browser submits to the callback, so it is as forgeable as any other form
 * value: anyone can replay a callback with `user={"email":"someone@else"}`
 * attached. Identity therefore comes from the id_token, which Apple signed and
 * which arrives from Apple's token endpoint over TLS; the name is decoration
 * and a forged one costs nothing.
 */
interface AppleFirstAuthUser {
  name?: { firstName?: string; lastName?: string };
}

const APPLE_ISSUER = 'https://appleid.apple.com';

/** Apple's proxy domain. An address here is not the person's own. */
export const APPLE_PRIVATE_RELAY_DOMAIN = '@privaterelay.appleid.com';

/**
 * The mail domains Apple itself hosts and does not reissue — the iCloud
 * equivalent of Google's gmail.com. Deliberately not the relay domain.
 */
const APPLE_HOSTED_DOMAINS = new Set(['icloud.com', 'me.com', 'mac.com']);

export function isAppleHostedAddress(email: string): boolean {
  const at = email.lastIndexOf('@');

  return at > 0 && APPLE_HOSTED_DOMAINS.has(email.slice(at + 1).toLowerCase());
}

/**
 * Sign in with Apple.
 *
 * Three things differ from Google, and each one is a trap:
 *
 * - **The callback is a POST.** Apple uses `response_mode=form_post`, so the
 *   redirect URI receives a form body rather than a query string. A GET route
 *   there simply never fires.
 * - **The client secret is a signed JWT, not a string.** `passport-apple`
 *   generates it per token exchange from the `.p8` key (ES256, `iss` = team id,
 *   `aud` = appleid.apple.com, 180 days), which is why there is no
 *   APPLE_CLIENT_SECRET env key to paste and let quietly expire.
 * - **The name and real email arrive only once**, in the `user` form field of
 *   the first authorization. A second authorization sends neither, so anything
 *   wanted from them has to be taken on that first callback.
 *
 * Decoded with JwtService rather than the `jsonwebtoken` package directly:
 * @nestjs/jwt already wraps it and is already a dependency here, so reaching
 * for the transitive one would mean declaring a second copy of the same library
 * to call the same function.
 *
 * The id_token is read with `decode`, not `verify`, and that is deliberate
 * rather than an oversight: `passport-apple` hands over the id_token it got
 * from Apple's **token endpoint**, server-to-server over TLS, authenticated
 * with the client secret. OIDC Core only requires signature verification for a
 * token received through the browser — which is the other id_token in this
 * flow, the one in the form body, and this code never touches it. The claims
 * that misconfiguration gets wrong are checked below.
 */
@Injectable()
export class AppleStrategy extends PassportStrategy(Strategy, 'apple', 6) {
  private readonly clientId: string;

  constructor(
    config: ConfigService,
    private readonly jwt: JwtService,
  ) {
    const clientId = config.get<string>('APPLE_CLIENT_ID')!;

    super({
      clientID: clientId,
      teamID: config.get<string>('APPLE_TEAM_ID')!,
      keyID: config.get<string>('APPLE_KEY_ID')!,
      // The .p8 contents, not a path: a file path inside a container is one
      // more thing to mount correctly, and the key is a secret like any other.
      privateKeyString: config.get<string>('APPLE_PRIVATE_KEY')!,
      callbackURL: config.get<string>('APPLE_CALLBACK_URL')!,
      // Needed for the `user` field of the first authorization, which arrives
      // on the request body and nowhere else.
      passReqToCallback: true,
      // The `state` parameter, bound to this browser — see
      // CookieStateStore for what it is defending against. Apple needs two
      // things Google does not, and `authorizationParams` below is the other.
      store: new CookieStateStore({
        provider: 'apple',
        // Apple form-POSTs the callback from its own origin, and a Lax cookie
        // is not sent on a cross-site POST at all — with 'lax' here every
        // sign-in would be refused for a missing cookie.
        sameSite: 'none',
        // Not conditional on NODE_ENV, unlike the refresh cookie: SameSite=None
        // without Secure is rejected outright, and Apple will not register an
        // http redirect URI anyway, so there is no environment where the
        // insecure form would be the working one.
        secure: true,
        path: new URL(config.get<string>('APPLE_CALLBACK_URL')!).pathname,
      }),
    });

    this.clientId = clientId;
  }

  /**
   * The parameter list is a contract with passport, not a free choice.
   * passport-oauth2 reads `verify.length` and passes `(req, accessToken,
   * refreshToken, params, profile, verified)` only when it is 6 — otherwise it
   * drops `params`, which is the slot passport-apple puts the **id_token** in.
   * Get it wrong and `idToken` silently receives the (always empty) profile,
   * so every sign-in fails with "no usable identity". Hence the explicit 6 in
   * `PassportStrategy` above, `profile` here to make the count right, and a
   * test that pins the arity.
   */
  validate(
    req: Request,
    _accessToken: string,
    _refreshToken: string,
    idToken: string,
    // Declared and unused on purpose: it is the fifth of the six arguments
    // passport passes, and writing it out is what makes the shape above
    // readable next to the dispatch it has to match.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _profile?: Profile,
  ): ExternalProfile {
    const claims = this.jwt.decode<AppleIdToken | null>(idToken);

    if (!claims?.sub) {
      throw new UnauthorizedException('Apple returned no usable identity.');
    }

    // Cheap, and it catches the failures that actually happen: a Service ID
    // that does not match the one the token was minted for, and a token from
    // somewhere that is not Apple.
    if (claims.iss !== APPLE_ISSUER) {
      throw new UnauthorizedException(
        'Apple identity token has a wrong issuer.',
      );
    }

    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.clientId)) {
      throw new UnauthorizedException(
        'Apple identity token was issued for a different client.',
      );
    }

    if (claims.exp !== undefined && claims.exp * 1000 <= Date.now()) {
      throw new UnauthorizedException('Apple identity token has expired.');
    }

    // **The id_token, and only the id_token.** Apple also puts an email in the
    // `user` form field of a first authorization, and taking it from there
    // would be an account-takeover route: that field is part of the body the
    // browser POSTs, so anyone replaying a callback can attach
    // `user={"email":"victim@example.com"}` and have it treated as an address
    // Apple vouched for — which is exactly what the linking gate in
    // ExternalIdentityService then trusts. The id_token comes from Apple's
    // token endpoint over TLS, authenticated with our client secret.
    const email = claims.email ?? null;

    return {
      provider: AuthProvider.APPLE,
      providerUserId: claims.sub,
      email,
      // Apple sends these as the strings "true"/"false" in the id_token, unlike
      // Google's JSON booleans. Both spellings of yes are accepted and nothing
      // else is, so an absent claim still reads as not verified.
      emailVerified: isTrue(claims.email_verified),
      // Whether Apple's word says who holds this mailbox *now* — see
      // ExternalProfile.emailHostedByProvider. Only Apple's own mail domains
      // qualify. A private-relay address does not: it is not the person's own
      // address, so it proves nothing about who owns an account that happens to
      // sit on it, and any match on one is refused rather than linked.
      emailHostedByProvider: email !== null && isAppleHostedAddress(email),
      displayName: this.displayName(req),
    };
  }

  /**
   * Keeps the state store in play.
   *
   * passport-apple's own `authorizationParams` sets `options.state` to five
   * random bytes, and passport-oauth2 checks `options.state` *before* it
   * reaches the store: a non-empty string there means "the caller is managing
   * state itself", so it puts that value in the URL and never calls
   * `store.store()` — and then, on the callback, never calls `store.verify()`
   * either. The result is a `state` parameter that round-trips and is checked
   * against nothing, which is indistinguishable from having none. Removing it
   * here is what makes the cookie store above actually run.
   */
  authorizationParams(options: object): AppleAuthorizationParams {
    const params = super.authorizationParams(options);

    // Both, deliberately: passport-apple returns the very object it was given,
    // so these are usually the same delete — but it is the one on `options`
    // that decides which branch passport-oauth2 takes, and relying on the
    // aliasing would make this break silently if the library stopped doing it.
    delete (params as { state?: unknown }).state;
    delete (options as { state?: unknown }).state;

    return params;
  }

  /**
   * Apple's first-authorization payload. A JSON *string* in a form field, so a
   * malformed one is a possibility rather than a type error — and it must not
   * take down a sign-in that is otherwise fine, since the name is decoration.
   */
  private firstAuthUser(req: Request): AppleFirstAuthUser | null {
    const raw = (req.body as { user?: unknown } | undefined)?.user;
    if (typeof raw !== 'string' || raw.length === 0) return null;

    try {
      return JSON.parse(raw) as AppleFirstAuthUser;
    } catch {
      return null;
    }
  }

  private displayName(req: Request): string | null {
    const name = this.firstAuthUser(req)?.name;
    const full = [name?.firstName, name?.lastName]
      .filter((part): part is string => Boolean(part))
      .join(' ');

    return full.length > 0 ? full : null;
  }
}

/** Accepts Apple's "true" and a real boolean; everything else is a no. */
function isTrue(value: boolean | string | undefined): boolean {
  return value === true || value === 'true';
}
