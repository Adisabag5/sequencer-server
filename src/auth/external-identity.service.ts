import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuthIdentity } from './entities/auth-identity';
import { AuthProvider } from './enums/auth-provider.enum';
import { AuthService, AuthSession } from './auth.service';
import { UserService } from '../user/user.service';
import { ProfileService } from '../profile/profile.service';
import { User } from '../user/entities/user.entity';
import { sameAddress } from './email-address';
import { EmailVerificationService } from './email-verification.service';
import {
  ExternalSignInError,
  ExternalSignInRefused,
} from './external-sign-in-error';

/**
 * What a provider tells us about the person who just signed in.
 *
 * Deliberately provider-agnostic: Apple's task adds a strategy that fills this
 * in and nothing else here changes. `emailVerified` is the provider's own
 * claim, not ours.
 */
export interface ExternalProfile {
  provider: AuthProvider;
  /** The provider's immutable subject id. Matched on instead of the email. */
  providerUserId: string;
  email: string | null;
  emailVerified: boolean;
  /**
   * Whether the provider *is* the mailbox, not merely an account that once
   * confirmed it — `@gmail.com` for Google.
   *
   * The distinction is the whole of the linking rule. `emailVerified` says the
   * provider confirmed the address at some point for that account, and it
   * stays true after the mailbox changes hands: an ex-employee's work address,
   * a lapsed domain, a Google account registered against someone else's
   * address years ago. Only where the provider hosts the mailbox, and never
   * reissues it, does its word say who holds it *now*. The strategy decides
   * this, so the rule here stays provider-agnostic.
   */
  emailHostedByProvider: boolean;
  displayName: string | null;
}

export const NO_EMAIL_AT_PROVIDER =
  'That account released no email address, so there is nothing to identify ' +
  'it by here.';

export const LINK_REQUIRED =
  'An account already exists for that email address. Sign in with its ' +
  'password: the provider confirming an address it does not host is not ' +
  'proof of who holds that mailbox today.';

export const UNVERIFIED_AT_PROVIDER =
  'That account has no confirmed email address at the provider, so it cannot ' +
  'be used to sign in here.';

export const ACCOUNT_MOVED =
  'That account changed while this sign-in was in progress, so it was not ' +
  'linked. Start again.';

export const LOCAL_ACCOUNT_UNVERIFIED =
  'An account already exists for that email address, and its address has not ' +
  'been confirmed. Confirm it from the link mailed at signup, then try again — ' +
  'linking an unconfirmed address would let whoever registered it take over ' +
  'the account it belongs to.';

/**
 * Turns an authenticated external profile into one of our own sessions.
 *
 * The three paths, and why the middle one is the whole point of the task order:
 *
 * 1. **Known identity** — we have seen this provider subject before. Sign in.
 * 2. **Known email, unknown identity** — link the two, *but only if both
 *    sides prove the address now*. Ours: the account's address was confirmed,
 *    or registering with someone else's address and waiting for them to use
 *    Google takes their account. Theirs: the provider hosts the mailbox
 *    (`emailHostedByProvider`), or a Google account holding a stale claim to
 *    an address that has since changed hands takes the account of whoever
 *    holds it today. Either missing, refuse.
 * 3. **Unknown email** — create the account. No password identity at all, which
 *    is what `auth_identities` exists to make possible. Confirmed from the
 *    provider's word only where that word is current, by the same rule.
 *
 * Every refusal is an `ExternalSignInRefused` carrying the code the client is
 * redirected with — see `ExternalSignInError`.
 */
@Injectable()
export class ExternalIdentityService {
  constructor(
    @InjectRepository(AuthIdentity)
    private readonly identityRepo: Repository<AuthIdentity>,
    private readonly userService: UserService,
    private readonly profileService: ProfileService,
    private readonly authService: AuthService,
    private readonly emailVerification: EmailVerificationService,
    private readonly dataSource: DataSource,
  ) {}

  async signIn(profile: ExternalProfile): Promise<AuthSession> {
    const existing = await this.identityRepo.findOne({
      where: {
        provider: profile.provider,
        providerUserId: profile.providerUserId,
      },
      relations: { user: true },
    });

    // Path 1. Note what is *not* checked here: whether the provider still says
    // the address is verified. The link was established once and the account is
    // ours now; re-deciding it on every sign-in would lock someone out of their
    // own account over a change at the provider.
    if (existing) return this.authService.startSessionFor(existing.user);

    // From here on we are about to trust the provider's email, so there has to
    // be one. Checked before the verification claim, and the order is what
    // picks the message: a profile with no address also has no verified
    // address, so the strategy reports both — and asking the person to confirm
    // an address the provider never shared sends them to fix the wrong thing.
    if (!profile.email) {
      throw new ExternalSignInRefused(
        ExternalSignInError.NoEmail,
        HttpStatus.UNAUTHORIZED,
        NO_EMAIL_AT_PROVIDER,
      );
    }

    // And the provider's own claim has to hold. An unverified address at the
    // provider is worth nothing: it is exactly as unproven as one typed into
    // our own signup form.
    if (!profile.emailVerified) {
      throw new ExternalSignInRefused(
        ExternalSignInError.ProviderUnverified,
        HttpStatus.UNAUTHORIZED,
        UNVERIFIED_AT_PROVIDER,
      );
    }

    const matched = await this.userService.findByEmail(profile.email);

    // Path 2 — the gate.
    if (matched) {
      // Their side of it, decided before anything is locked: it is a fact
      // about the provider's profile, not about our row. Refused, the person
      // still has a way in — the password the account was registered with.
      if (!profile.emailHostedByProvider) {
        throw new ExternalSignInRefused(
          ExternalSignInError.LinkRequired,
          HttpStatus.CONFLICT,
          LINK_REQUIRED,
        );
      }

      return this.authService.startSessionFor(
        await this.link(profile, matched.id),
      );
    }

    // Path 3.
    const created = await this.createUser(profile);

    // After the commit, not inside it: the mail is not part of the account,
    // and `sendTo` never throws — a provider outage must not undo a sign-up
    // that succeeded. A no-op for an address that is already confirmed.
    await this.emailVerification.sendTo(created);

    return this.authService.startSessionFor(created);
  }

  /**
   * Path 2, done atomically.
   *
   * The gate is a read of the account's address and its verification followed
   * by a write that trusts both, so it has to hold the row for the length of
   * the decision. `PATCH /user/:id` can change an address and clear its
   * verification in its own transaction, and unlocked the interleaving is:
   * match on the address, admin commits a new one, link anyway — which links a
   * Google identity to an account that no longer has the address the match was
   * made on, and whose verification has just been withdrawn.
   *
   * So the account is re-read `FOR UPDATE` and both facts are checked again
   * inside the lock. `findByEmail` above stays: it answers which row to lock,
   * and nothing is decided from it.
   */
  private link(profile: ExternalProfile, userId: string): Promise<User> {
    return this.dataSource.transaction(async (manager) => {
      const user = await manager.findOne(User, {
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });

      // Gone, or no longer the account that address belongs to. Either way the
      // match this sign-in was built on is stale, and the honest answer is to
      // refuse rather than link to whatever the row says now.
      if (!user || !sameAddress(user.email, profile.email!)) {
        throw new ExternalSignInRefused(
          ExternalSignInError.AccountMoved,
          HttpStatus.CONFLICT,
          ACCOUNT_MOVED,
        );
      }

      if (user.emailVerifiedAt === null) {
        throw new ExternalSignInRefused(
          ExternalSignInError.AccountUnconfirmed,
          HttpStatus.CONFLICT,
          LOCAL_ACCOUNT_UNVERIFIED,
        );
      }

      await manager.save(
        manager.create(AuthIdentity, {
          userId: user.id,
          provider: profile.provider,
          providerUserId: profile.providerUserId,
          passwordHash: null,
        }),
      );

      return user;
    });
  }

  /**
   * A brand-new account with no password.
   *
   * Confirmed straight away where the provider hosts the mailbox: there its
   * claim is current, and mailing someone to confirm a Gmail address Google
   * just confirmed would be theatre. Anywhere else the claim may be years
   * stale, so the account starts unconfirmed and gets the same link a password
   * signup does. Unconfirmed accounts work normally, so this costs the person
   * nothing but a nag — and setting it from a stale claim would make the
   * account a target for the gate above, which trusts a confirmed address.
   *
   * One transaction, for the same reason signup is: a committed user with no
   * identity is an account nobody can ever sign in to.
   */
  private createUser(profile: ExternalProfile): Promise<User> {
    return this.dataSource.transaction(async (manager) => {
      const user = await manager.save(
        manager.create(User, {
          email: profile.email!,
          emailVerifiedAt: profile.emailHostedByProvider ? new Date() : null,
        }),
      );
      await this.profileService.createForUser(manager, user.id, user.email);
      await manager.save(
        manager.create(AuthIdentity, {
          userId: user.id,
          provider: profile.provider,
          providerUserId: profile.providerUserId,
          passwordHash: null,
        }),
      );

      return user;
    });
  }
}
