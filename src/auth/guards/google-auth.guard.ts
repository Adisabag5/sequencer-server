import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import { rememberRefreshCookiePath } from '../cookies';

/**
 * Runs the 'google' passport strategy.
 *
 * A named class rather than `AuthGuard('google')` inline, for the same reason
 * JwtRefreshGuard is one: `AuthGuard('google')` returns a *new* class on every
 * call, so there is no stable reference for `overrideGuard()` in a test and no
 * single name to read in a stack trace.
 *
 * On GET /auth/google it issues the redirect to Google and the handler never
 * runs. On the callback it exchanges the code, calls GoogleStrategy.validate()
 * and puts the result on `request.user`.
 */
@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  constructor(private readonly config: ConfigService) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();

    // The start request is the only place the client's API base is visible —
    // the callback's path is Google console configuration, not the client's
    // choice — and the handler for this route never runs, because the strategy
    // redirects from inside super.canActivate(). So the note is taken here, on
    // the way past. See OAUTH_REFRESH_PATH_COOKIE for what it is for.
    if (!isCallback(req)) {
      rememberRefreshCookiePath(req, http.getResponse<Response>(), this.config);
    }

    return super.canActivate(context);
  }
}

/**
 * Reading the URL rather than asking which handler this is: comparing against
 * `GoogleAuthController.prototype.callback` would mean importing the controller
 * that imports this guard, and a method name in a string is a worse hostage to
 * a rename than the route itself.
 */
function isCallback(req: Request): boolean {
  const [path] = req.originalUrl.split('?');

  return path.endsWith('/callback');
}
