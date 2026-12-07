import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { createHash, randomBytes } from 'crypto';
import { EmailVerificationToken } from './entities/email-verification-token';
import { UserService } from '../user/user.service';
import { User } from '../user/entities/user.entity';
import { MailService } from '../mail/mail.service';
import {
  VERIFICATION_TOKEN_BYTES,
  VERIFICATION_TOKEN_TTL_MS,
} from '../config/verification';
import { API_VERSIONED_PREFIX } from '../config/api-prefix';

/**
 * One message for every way a token can fail, so the response carries no
 * information about which way it was. Exported so a test asserts on the same
 * string the route returns rather than a copy of it.
 */
export const INVALID_TOKEN =
  'That verification link is not valid. It may have expired or already been ' +
  `used — request a new one from POST /${API_VERSIONED_PREFIX}/auth/resend-verification.`;

/**
 * Issues and redeems the links that confirm someone owns the address they typed.
 *
 * This is the gate third-party sign-in waits on, not a nicety. Linking a Google
 * or Apple identity to an account by matching email addresses is only safe if
 * the account's address was proven; otherwise registering with someone else's
 * address and waiting for them to use social sign-in hands over their account.
 * Nothing here blocks an unverified user from using the app — that was the
 * explicit call — it only makes the proof available to whatever needs it.
 */
@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    @InjectRepository(EmailVerificationToken)
    private readonly tokenRepo: Repository<EmailVerificationToken>,
    private readonly userService: UserService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Mints a link and mails it. Never throws: signup calls this, and a provider
   * outage must not fail an account creation that already succeeded.
   */
  async sendTo(user: User): Promise<void> {
    if (user.emailVerifiedAt !== null) return;

    try {
      const token = await this.issue(user);
      await this.mail.send(this.buildMail(user.email, token));
    } catch (error) {
      this.logger.error(
        `Could not issue a verification link for user ${user.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Redeems a token.
   *
   * Unknown, expired and already-used all answer the same 400. Telling them
   * apart would say whether a given token ever existed, which is a slow
   * enumeration oracle over the token space and, worse, over who has an
   * unconfirmed account — the same reasoning that makes signin's 401 generic.
   */
  async verify(token: string): Promise<{ message: string }> {
    const tokenHash = this.hash(token);

    // One transaction, because consuming the token and confirming the address
    // are one fact: a failure between them would spend the link and leave the
    // address unverified, with nothing left to retry with.
    return this.dataSource.transaction(async (manager) => {
      const stored = await manager.findOne(EmailVerificationToken, {
        where: { tokenHash },
      });

      const usable = stored !== null && stored.expiresAt.getTime() > Date.now();

      if (!usable) throw new BadRequestException(INVALID_TOKEN);

      // A conditional claim, not read-then-write: `used_at IS NULL` is part of
      // the UPDATE, so of two requests arriving together exactly one updates a
      // row. Checking `usedAt` in JavaScript first would let both pass.
      const claimed = await manager.update(
        EmailVerificationToken,
        { tokenHash, usedAt: IsNull() },
        { usedAt: new Date() },
      );

      if (claimed.affected !== 1) throw new BadRequestException(INVALID_TOKEN);

      const user = await manager.findOne(User, {
        where: { id: stored.userId },
      });

      // The address the link was mailed to must still be the account's. If it
      // changed, this token proves something about an address the account no
      // longer has, and confirming the new one would confirm an address nobody
      // proved. Same generic 400: which way a token failed is not the
      // caller's business.
      if (!user || !sameAddress(user.email, stored.email)) {
        throw new BadRequestException(INVALID_TOKEN);
      }

      await manager.update(
        User,
        { id: user.id },
        { emailVerifiedAt: new Date() },
      );

      return { message: 'Email address confirmed.' };
    });
  }

  /**
   * Sends a fresh link, if there is anything to send one for.
   *
   * The answer is the same whether the address is unknown, already confirmed or
   * genuinely pending. An honest "no account with that address" would turn a
   * public, unauthenticated route into a list of who has registered here.
   */
  async resendTo(email: string): Promise<{ message: string }> {
    const user = await this.userService.findByEmail(email);

    if (user && user.emailVerifiedAt === null) await this.sendTo(user);

    return {
      message:
        'If that address needs confirming, a new link is on its way to it.',
    };
  }

  private async issue(user: User): Promise<string> {
    const token = randomBytes(VERIFICATION_TOKEN_BYTES).toString('base64url');

    await this.tokenRepo.save(
      this.tokenRepo.create({
        userId: user.id,
        // Bound to the address, not just the account — see the entity.
        email: user.email,
        tokenHash: this.hash(token),
        expiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
        usedAt: null,
      }),
    );

    return token;
  }

  /**
   * Where the link points. APP_URL, not CORS_ORIGIN's first entry: that list is
   * about who may call the API, and reusing it here would make a mailed link
   * change meaning the next time an origin is added.
   */
  private verificationUrl(token: string): string {
    const base = (this.config.get<string>('APP_URL') ?? '').replace(/\/+$/, '');

    return `${base}/verify-email?token=${encodeURIComponent(token)}`;
  }

  private buildMail(to: string, token: string) {
    const url = this.verificationUrl(token);
    const hours = Math.round(VERIFICATION_TOKEN_TTL_MS / 3_600_000);

    return {
      to,
      subject: 'Confirm your email address',
      text:
        `Confirm your address to finish setting up your Pulse account:\n\n` +
        `${url}\n\n` +
        `The link works once and expires in ${hours} hours. If you did not ` +
        `sign up, you can ignore this — no account action is taken until the ` +
        `link is clicked.`,
      html:
        `<p>Confirm your address to finish setting up your Pulse account:</p>` +
        `<p><a href="${url}">Confirm my email address</a></p>` +
        `<p>The link works once and expires in ${hours} hours. If you did ` +
        `not sign up, you can ignore this — no account action is taken until ` +
        `the link is clicked.</p>`,
    };
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}

/**
 * Addresses compare case-insensitively on the domain and, in practice, on the
 * local part too: every provider worth naming treats them that way, and the
 * alternative here is refusing a link because a confirmation arrived for
 * `Adi@Example.com`.
 */
function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
