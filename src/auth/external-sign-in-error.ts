import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Why a third-party sign-in was refused, as the client is told it.
 *
 * These strings are a contract with Pulse: the callback is a full-page browser
 * navigation, so a refusal cannot be a JSON body the client reads — there is no
 * client code running to read it, and the person would be left looking at raw
 * JSON. It is a redirect to `APP_URL/auth/callback?error=<code>` instead, and
 * Pulse picks the words. Renaming a value breaks the deployed client.
 */
export enum ExternalSignInError {
  /** The person pressed Cancel on the provider's consent screen. */
  Cancelled = 'cancelled',
  /** The provider has not confirmed its own account's address. */
  ProviderUnverified = 'provider_unverified',
  /** The provider released no address at all. */
  NoEmail = 'no_email',
  /**
   * An account here has the address, and has not confirmed it. Linking would
   * hand whoever registered it the account of the address's real owner.
   */
  AccountUnconfirmed = 'account_unconfirmed',
  /**
   * An account here has the address, and the provider's word for it is not
   * proof of who holds that mailbox today. The person signs in with their
   * password instead.
   */
  LinkRequired = 'link_required',
  /** The account changed under the sign-in; starting again resolves it. */
  AccountMoved = 'account_moved',
  /** Anything else: a bad or replayed callback, or a fault of ours. */
  Failed = 'failed',
}

/**
 * A refusal that knows its own code.
 *
 * Still an HttpException with the status it always had, so it means the same
 * thing anywhere else it might surface. The code is what the callback's filter
 * reads to build the redirect; the message is for the log.
 */
export class ExternalSignInRefused extends HttpException {
  constructor(
    readonly code: ExternalSignInError,
    status: HttpStatus,
    message: string,
  ) {
    super(message, status);
  }
}
