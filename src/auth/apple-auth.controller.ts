import {
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from './decorators/public.decorator';
import { AppleAuthGuard } from './guards/apple-auth.guard';
import { sendCallbackRefreshCookie } from './cookies';
import {
  ExternalIdentityService,
  ExternalProfile,
} from './external-identity.service';
import {
  clientCallbackUrl,
  OAuthCallbackFilter,
} from './oauth-callback.filter';

interface AppleCallbackRequest extends Request {
  user: ExternalProfile;
}

/**
 * The two Apple routes, in their own controller so they can be left
 * unregistered when Apple is not configured — see AppleAuthModule.
 *
 * Note the callback is a **POST**, not a GET. Apple uses
 * `response_mode=form_post`, so it submits a form to the redirect URI rather
 * than redirecting with a query string; a GET route here would never fire, and
 * the symptom is a sign-in that dead-ends with no error anywhere.
 */
@ApiTags('auth')
@Controller('auth/apple')
export class AppleAuthController {
  constructor(
    private readonly externalIdentity: ExternalIdentityService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @UseGuards(AppleAuthGuard)
  @ApiOperation({
    summary: "Start Apple sign-in (redirects to Apple's consent screen)",
    description:
      'A browser navigation, not an API call. The guard issues the redirect; ' +
      'this handler never runs.',
  })
  @Get()
  start(): void {}

  /**
   * Always a 302 back to the client: to `/auth/callback` on success, and to
   * `/auth/callback?error=<code>` on every refusal and failure — see
   * OAuthCallbackFilter.
   */
  @Public()
  @UseGuards(AppleAuthGuard)
  @UseFilters(OAuthCallbackFilter)
  @ApiExcludeEndpoint()
  @Post('callback')
  async callback(
    @Req() req: AppleCallbackRequest,
    @Res() res: Response,
  ): Promise<void> {
    const session = await this.externalIdentity.signIn(req.user);

    sendCallbackRefreshCookie(req, res, this.config, session);

    // Same as Google's: the refresh cookie crosses and nothing else. A token in
    // the URL would land in history, the Referer header and any log between
    // here and the client.
    res.redirect(clientCallbackUrl(this.config));
  }
}
