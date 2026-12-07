import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuthService, AuthResponse, AuthSession } from './auth.service';
import { SignInDto } from './dto/sign-in.dto';
import { AuthResponseDto, MessageResponseDto } from './dto/auth-response.dto';
import { CreateUserDto } from '../user/dto/create-user.dto';
import { Public } from './decorators/public.decorator';
import { JwtRefreshGuard } from './guards/jwt-refresh.guard';
import {
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATHS,
  refreshCookieOptions,
  refreshCookiePath,
} from './cookies';
import { REFRESH_COOKIE_SCHEME } from '../config/swagger';
import { Throttle } from '@nestjs/throttler';
import { AUTH_THROTTLE } from '../config/throttle';
import { API_VERSIONED_PREFIX } from '../config/api-prefix';

interface RefreshRequest extends Request {
  user: { id: string; refreshToken: string };
}

const SETS_REFRESH_COOKIE =
  `Also sets the httpOnly refresh cookie on /${API_VERSIONED_PREFIX}/auth. ` +
  'Swagger UI cannot show it — the browser stores it and sends it on ' +
  'refresh/signout by itself.';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary: 'Create an account and start a session',
    description: `Public. 10/min per IP, then blocked for 5 minutes. ${SETS_REFRESH_COOKIE}`,
  })
  @ApiCreatedResponse({ type: AuthResponseDto })
  @ApiConflictResponse({ description: 'That email already has an account.' })
  @ApiTooManyRequestsResponse({ description: 'Over the strict auth budget.' })
  @Post('signup')
  async signup(
    @Body() createUserDto: CreateUserDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    return this.sendSession(
      await this.authService.signup(createUserDto),
      req,
      res,
    );
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start a session',
    description:
      '200 rather than 201, because nothing is created. An unknown email and ' +
      'a wrong password return the same generic 401 on purpose: ' +
      'distinguishable answers would make this an account-enumeration ' +
      `oracle. ${SETS_REFRESH_COOKIE}`,
  })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials.' })
  @ApiTooManyRequestsResponse({ description: 'Over the strict auth budget.' })
  @Post('signin')
  async signIn(
    @Body() signInDto: SignInDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const session = await this.authService.signIn(
      signInDto.email,
      signInDto.password,
    );

    return this.sendSession(session, req, res);
  }

  @Public()
  @UseGuards(JwtRefreshGuard)
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth(REFRESH_COOKIE_SCHEME)
  @ApiOperation({
    summary: 'Rotate the refresh token and mint a new access token',
    description:
      'Authenticated by the refresh cookie, not the Bearer header, so there ' +
      'is nothing to paste into Authorize. Every call revokes the token it ' +
      'was given and issues a new one; replaying a token that was already ' +
      'rotated means two parties hold it, and revokes every session for that ' +
      'user. Keeps the default 120/min budget, because it fires on every page ' +
      `load. ${SETS_REFRESH_COOKIE}`,
  })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiUnauthorizedResponse({
    description: 'Missing, unknown, expired, revoked or replayed token.',
  })
  @Post('refresh')
  async refresh(
    @Req() req: RefreshRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const session = await this.authService.refresh(req.user.refreshToken);

    return this.sendSession(session, req, res);
  }

  @Public()
  @UseGuards(JwtRefreshGuard)
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth(REFRESH_COOKIE_SCHEME)
  @ApiOperation({
    summary: 'End this session',
    description:
      'Cookie-authenticated, and revokes only the session the cookie names — ' +
      'signing out on a laptop leaves the phone signed in.',
  })
  @ApiOkResponse({ type: MessageResponseDto })
  @ApiUnauthorizedResponse({ description: 'Missing or unknown token.' })
  @Post('signout')
  async signOut(
    @Req() req: RefreshRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ message: string }> {
    const result = await this.authService.signOut(req.user.refreshToken);

    // Both paths, not just this request's. A session started before the
    // versioning deploy has its cookie at the other one, and clearing only
    // this path would leave that cookie in the browser — pointing at a token
    // that is now revoked, so every refresh 401s until it expires on its own.
    for (const path of REFRESH_COOKIE_PATHS) {
      res.clearCookie(REFRESH_COOKIE, refreshCookieOptions(this.config, path));
    }

    return result;
  }

  private sendSession(
    session: AuthSession,
    req: Request,
    res: Response,
  ): AuthResponse {
    res.cookie(
      REFRESH_COOKIE,
      session.refresh_token,
      refreshCookieOptions(
        this.config,
        // Scoped to the paths this client actually calls — see cookies.ts.
        refreshCookiePath(req),
        session.refresh_expires_at,
      ),
    );

    return { access_token: session.access_token, user: session.user };
  }
}
