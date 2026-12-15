import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';

/**
 * Runs the 'apple' passport strategy. Named for the same reasons
 * GoogleAuthGuard is: a stable reference for `overrideGuard()` in a test, and
 * one name in a stack trace.
 *
 * It also drops a malformed `user` field before passport sees it.
 * `passport-apple`'s `authenticate` does a bare `JSON.parse(req.body.user)`
 * with no try/catch, so `user=%7B` — a form value anyone can post to a public
 * route — throws a SyntaxError out of the guard. That is a 500 and a logged
 * stack for a request that is simply malformed, which inverts what the error
 * filter is for: a 4xx is the client being told no, a 5xx is our bug. The field
 * carries the display name and nothing identity depends on (see
 * AppleStrategy), so discarding an unparseable one loses nothing.
 *
 * And it answers an `error` from Apple itself, which passport cannot see.
 * When someone cancels on Apple's screen, Apple form-POSTs
 * `error=user_cancelled_authorize` to the callback. passport-oauth2 looks for
 * `error` only in `req.query`, and passport-apple's attempt to copy the body
 * there (`req.query = {...}`) is a silent no-op under Express 5, where `query`
 * is a getter. So passport sees no error and no code, and does what it does for
 * a request with neither: starts a fresh authorization, sending the person
 * straight back to the screen they just cancelled. Refusing here gives the same
 * outcome Google's `access_denied` gets — a 401 — instead of a loop.
 */
@Injectable()
export class AppleAuthGuard extends AuthGuard('apple') implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const body = req.body as { user?: unknown; error?: unknown } | undefined;

    if (body && typeof body.error === 'string' && body.error.length > 0) {
      throw new UnauthorizedException(
        body.error === APPLE_USER_CANCELLED
          ? 'Apple sign-in was cancelled.'
          : 'Apple refused the sign-in.',
      );
    }

    if (body && 'user' in body && !isJsonObject(body.user)) {
      delete body.user;
    }

    return super.canActivate(context);
  }
}

/** What Apple posts when the person cancels on its consent screen. */
const APPLE_USER_CANCELLED = 'user_cancelled_authorize';

/** A string passport can parse into the object it then assigns. */
function isJsonObject(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;

  try {
    return typeof JSON.parse(value) === 'object';
  } catch {
    return false;
  }
}
