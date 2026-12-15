import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import { rememberRefreshCookiePath } from '../cookies';
import {
  ExternalSignInError,
  ExternalSignInRefused,
} from '../external-sign-in-error';

/** What Apple posts when the person cancels on its consent screen. */
const APPLE_USER_CANCELLED = 'user_cancelled_authorize';

/**
 * Runs the 'apple' passport strategy. Named for the same reasons
 * GoogleAuthGuard is: a stable reference for `overrideGuard()` in a test, and
 * one name in a stack trace. And like Google's, it notes the client's API base
 * on the start request — see OAUTH_REFRESH_PATH_COOKIE.
 *
 * It also deals with two things passport gets wrong about Apple's callback.
 *
 * **An `error` from Apple.** When someone cancels on Apple's screen, Apple
 * form-POSTs `error=user_cancelled_authorize`. passport-oauth2 looks for
 * `error` only in `req.query`, and passport-apple's attempt to copy the body
 * there (`req.query = {...}`) is a silent no-op under Express 5, where `query`
 * is a getter. So passport sees no error and no code, and does what it does for
 * a request with neither: starts a fresh authorization, sending the person
 * straight back to the screen they just cancelled. Refusing here instead lets
 * OAuthCallbackFilter redirect to the client with `cancelled`, exactly as a
 * Google cancel ends.
 *
 * **A malformed `user` field.** passport-apple's `authenticate` does a bare
 * `JSON.parse(req.body.user)` with no try/catch, so `user=%7B` — a form value
 * anyone can post to a public route — throws a SyntaxError out of the guard,
 * which the filter would log as our fault. The field carries the display name
 * and nothing identity depends on (see AppleStrategy), so discarding an
 * unparseable one loses nothing.
 */
@Injectable()
export class AppleAuthGuard extends AuthGuard('apple') implements CanActivate {
  constructor(private readonly config: ConfigService) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const body = req.body as { user?: unknown; error?: unknown } | undefined;

    if (!isCallback(req)) {
      rememberRefreshCookiePath(
        req,
        http.getResponse<Response>(),
        this.config,
        {
          crossSitePost: true,
        },
      );
    }

    if (body && typeof body.error === 'string' && body.error.length > 0) {
      throw body.error === APPLE_USER_CANCELLED
        ? new ExternalSignInRefused(
            ExternalSignInError.Cancelled,
            HttpStatus.UNAUTHORIZED,
            'Apple sign-in was cancelled.',
          )
        : new ExternalSignInRefused(
            ExternalSignInError.Failed,
            HttpStatus.UNAUTHORIZED,
            'Apple refused the sign-in.',
          );
    }

    if (body && 'user' in body && !isJsonObject(body.user)) {
      delete body.user;
    }

    return super.canActivate(context);
  }
}

/** Same test as GoogleAuthGuard's, for the same reasons. */
function isCallback(req: Request): boolean {
  const [path] = (req.originalUrl ?? req.url ?? '').split('?');

  return path.endsWith('/callback');
}

/** A string passport can parse into the object it then assigns. */
function isJsonObject(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;

  try {
    return typeof JSON.parse(value) === 'object';
  } catch {
    return false;
  }
}
