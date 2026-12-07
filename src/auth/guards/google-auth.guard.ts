import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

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
export class GoogleAuthGuard extends AuthGuard('google') {}
