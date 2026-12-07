import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiConflictResponse,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from './decorators/public.decorator';
import { GoogleAuthGuard } from './guards/google-auth.guard';
import { sendCallbackRefreshCookie } from './cookies';
import {
  ExternalIdentityService,
  ExternalProfile,
} from './external-identity.service';

interface GoogleCallbackRequest extends Request {
  /** What GoogleStrategy.validate() returned. */
  user: ExternalProfile;
}

/**
 * The two Google routes, in their own controller so they can be left
 * unregistered when Google is not configured — see GoogleAuthModule.
 *
 * Both are @Public(): the caller arrives with no access token, which is the
 * entire point. The callback is authenticated by Google's code, checked by the
 * strategy before the handler runs.
 */
@ApiTags('auth')
@Controller('auth/google')
export class GoogleAuthController {
  constructor(
    private readonly externalIdentity: ExternalIdentityService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @UseGuards(GoogleAuthGuard)
  @ApiOperation({
    summary: "Start Google sign-in (redirects to Google's consent screen)",
    description:
      'A browser navigation, not an API call — there is nothing to try from ' +
      'this page. The guard issues the redirect; this handler never runs.',
  })
  @Get()
  start(): void {}

  @Public()
  @UseGuards(GoogleAuthGuard)
  @ApiExcludeEndpoint()
  @ApiUnauthorizedResponse({
    description: "The Google account's own email address is not confirmed.",
  })
  @ApiConflictResponse({
    description:
      'An account exists for that address and has not confirmed it. Linking ' +
      'would be an account takeover, so it is refused.',
  })
  @Get('callback')
  async callback(
    @Req() req: GoogleCallbackRequest,
    @Res() res: Response,
  ): Promise<void> {
    const session = await this.externalIdentity.signIn(req.user);

    // Not sendRefreshCookie: the cookie's Path has to match the base the
    // client calls, and a callback's own path is set in Google's console. See
    // OAUTH_REFRESH_PATH_COOKIE in cookies.ts.
    sendCallbackRefreshCookie(req, res, this.config, session);

    // Redirect with the refresh cookie and *no access token in the URL*.
    //
    // The obvious alternative — appending the access token as a query param or
    // a fragment — puts a live credential into browser history, the Referer
    // header and any logging in between. Instead the client lands on its own
    // page and calls POST /auth/refresh, which it already does on every page
    // load: the httpOnly cookie is the only thing that crossed the boundary,
    // and the access token is minted where it always is.
    res.redirect(`${this.appUrl()}/auth/callback`);
  }

  private appUrl(): string {
    return (this.config.get<string>('APP_URL') ?? '').replace(/\/+$/, '');
  }
}
