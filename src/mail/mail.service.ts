import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** One transactional email. Plain text and HTML, because clients differ. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

/**
 * Sends transactional mail through Resend.
 *
 * **A no-op when `RESEND_API_KEY` is unset**, which is every dev machine and
 * both test suites. That is deliberate and load-bearing: signup sends a
 * verification mail, so a mail layer that threw or hung without a provider
 * would make signup — and therefore most of the test suite — depend on a
 * network and an API key. Unset, it logs what it would have sent and returns.
 *
 * Called through `fetch` rather than the `resend` SDK. One HTTP POST does not
 * need a dependency, and the request below is the whole protocol: what goes
 * over the wire is visible in this file instead of behind a package.
 *
 * It never throws at the caller. A provider outage must not fail a signup that
 * otherwise succeeded — the account exists, the mail can be resent, and a 500
 * here would leave the user with an account they were told they did not get.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService) {}

  /** True when a provider is configured and mail will actually leave. */
  get isEnabled(): boolean {
    return Boolean(this.config.get<string>('RESEND_API_KEY'));
  }

  async send(mail: Mail): Promise<boolean> {
    const apiKey = this.config.get<string>('RESEND_API_KEY');

    if (!apiKey) {
      // The subject and recipient, never the body: a verification body holds a
      // token, and a token in a log file is a token in a log file.
      this.logger.log(
        `RESEND_API_KEY unset — not sending "${mail.subject}" to ${mail.to}`,
      );

      return false;
    }

    try {
      const response = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.config.get<string>('MAIL_FROM'),
          to: [mail.to],
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        }),
      });

      if (!response.ok) {
        // Status and provider message only. Whatever the caller was sending is
        // the caller's business, and in this app it contains a secret.
        this.logger.error(
          `Resend refused "${mail.subject}": ${response.status} ${await response
            .text()
            .catch(() => '<no body>')}`,
        );

        return false;
      }

      return true;
    } catch (error) {
      this.logger.error(
        `Could not reach Resend for "${mail.subject}"`,
        error instanceof Error ? error.stack : String(error),
      );

      return false;
    }
  }
}
