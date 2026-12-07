import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuthIdentity } from './entities/auth-identity';
import { AuthProvider } from './enums/auth-provider.enum';
import { AuthService, AuthSession } from './auth.service';
import { UserService } from '../user/user.service';
import { ProfileService } from '../profile/profile.service';
import { User } from '../user/entities/user.entity';
import { sameAddress } from './email-address';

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
  displayName: string | null;
}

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
 * 2. **Known email, unknown identity** — link the two, *but only if our
 *    account's address was confirmed*. If it was not, refuse. Registering with
 *    someone else's address and waiting for them to use Google is a known
 *    account-takeover path, and this single check is what closes it. It is also
 *    why email verification had to land first.
 * 3. **Unknown email** — create the account. No password identity at all, which
 *    is what `auth_identities` exists to make possible.
 */
@Injectable()
export class ExternalIdentityService {
  constructor(
    @InjectRepository(AuthIdentity)
    private readonly identityRepo: Repository<AuthIdentity>,
    private readonly userService: UserService,
    private readonly profileService: ProfileService,
    private readonly authService: AuthService,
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

    // From here on we are about to trust the provider's email, so its own claim
    // has to hold. An unverified address at the provider is worth nothing: it
    // is exactly as unproven as one typed into our own signup form.
    if (!profile.emailVerified) {
      throw new UnauthorizedException(UNVERIFIED_AT_PROVIDER);
    }

    if (!profile.email) {
      throw new UnauthorizedException(
        'That account released no email address, so there is nothing to ' +
          'identify it by here.',
      );
    }

    const matched = await this.userService.findByEmail(profile.email);

    // Path 2 — the gate.
    if (matched) {
      return this.authService.startSessionFor(
        await this.link(profile, matched.id),
      );
    }

    // Path 3.
    return this.authService.startSessionFor(await this.createUser(profile));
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
        throw new ConflictException(ACCOUNT_MOVED);
      }

      if (user.emailVerifiedAt === null) {
        throw new ConflictException(LOCAL_ACCOUNT_UNVERIFIED);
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
   * `email_verified_at` is set from the provider's claim rather than left null
   * and mailed about: the address is already proven, and nagging someone to
   * confirm an address Google just confirmed would be theatre. It also means
   * they can later add a password, or link Apple, without being refused by the
   * gate above.
   *
   * One transaction, for the same reason signup is: a committed user with no
   * identity is an account nobody can ever sign in to.
   */
  private createUser(profile: ExternalProfile): Promise<User> {
    return this.dataSource.transaction(async (manager) => {
      const user = await manager.save(
        manager.create(User, {
          email: profile.email!,
          emailVerifiedAt: new Date(),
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
