import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import {
  ExternalSignInError,
  ExternalSignInRefused,
} from './external-sign-in-error';
import { forgetRefreshCookiePath } from './cookies';

/**
 * Where the client lands after a third-party sign-in, with or without an error.
 *
 * `APP_URL`, because the callback is a browser navigation that has to end up on
 * Pulse — the same origin as the API in production, a different one in
 * development.
 */
export function clientCallbackUrl(
  config: ConfigService,
  error?: ExternalSignInError,
): string {
  const base = (config.get<string>('APP_URL') ?? '').replace(/\/+$/, '');
  const url = `${base}/auth/callback`;

  return error ? `${url}?error=${encodeURIComponent(error)}` : url;
}

/**
 * Turns every failure on an OAuth callback into a redirect back to the client.
 *
 * The callback is reached by the provider redirecting the *browser*, so there
 * is no client code waiting on a response: a JSON error body is what the person
 * would be left looking at, and Pulse could do nothing with it. So nothing
 * leaves this route as anything but a 302 to `/auth/callback?error=<code>`, and
 * Pulse chooses the words.
 *
 * Method-scoped on the callback, and catching everything, because the failures
 * come from two places: the guard (a Cancel on the consent screen, a bad or
 * replayed `state`, a code Google will not exchange) and the handler (the
 * linking rules). Guards run inside a route's exception zone, so one filter on
 * the route sees both.
 *
 * Logging follows the global filter's rule: a refusal is the client being told
 * no and is not logged; anything that is not an HttpException, or is a 5xx, is
 * a fault of ours and is logged with its stack — it is about to become the bare
 * code `failed`, so the log is the only place the cause survives.
 */
@Injectable()
@Catch()
export class OAuthCallbackFilter implements ExceptionFilter {
  private readonly logger = new Logger(OAuthCallbackFilter.name);

  constructor(private readonly config: ConfigService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const code = codeFor(exception, req);

    if (isOurFault(exception)) {
      this.logger.error(
        `OAuth callback failed: ${req.method} ${req.originalUrl.split('?')[0]}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    forgetRefreshCookiePath(res, this.config);
    res.redirect(clientCallbackUrl(this.config, code));
  }
}

function codeFor(exception: unknown, req: Request): ExternalSignInError {
  if (exception instanceof ExternalSignInRefused) return exception.code;

  // The provider sends the browser back with `?error=access_denied` when the
  // person presses Cancel, and passport turns that into a 401 like any other
  // authentication failure. The query is the only place the difference is
  // still visible — and it is a difference worth keeping, because "you
  // cancelled" is not an error to show anyone.
  if (req.query?.error === 'access_denied')
    return ExternalSignInError.Cancelled;

  return ExternalSignInError.Failed;
}

function isOurFault(exception: unknown): boolean {
  return !(exception instanceof HttpException) || exception.getStatus() >= 500;
}
