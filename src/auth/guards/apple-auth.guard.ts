import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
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
 */
@Injectable()
export class AppleAuthGuard extends AuthGuard('apple') implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const body = req.body as { user?: unknown } | undefined;

    if (body && 'user' in body && !isJsonObject(body.user)) {
      delete body.user;
    }

    return super.canActivate(context);
  }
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
