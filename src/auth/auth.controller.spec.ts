import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { User } from '../user/entities/user.entity';
import { REFRESH_COOKIE } from './cookies';
import { API_PREFIX, API_VERSIONED_PREFIX } from '../config/api-prefix';
import { EmailVerificationService } from './email-verification.service';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: {
    signIn: jest.Mock;
    signup: jest.Mock;
    signOut: jest.Mock;
    refresh: jest.Mock;
  };
  let emailVerification: { verify: jest.Mock; resendTo: jest.Mock };
  let res: { cookie: jest.Mock; clearCookie: jest.Mock };

  const session = () => ({
    access_token: 'access.jwt',
    refresh_token: 'refresh.jwt',
    refresh_expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000),
    user: Object.assign(new User(), { id: '1', email: 'adi@example.com' }),
  });

  beforeEach(async () => {
    authService = {
      signIn: jest.fn().mockResolvedValue(session()),
      signup: jest.fn().mockResolvedValue(session()),
      refresh: jest.fn().mockResolvedValue(session()),
      signOut: jest.fn().mockResolvedValue({ message: 'Signed out.' }),
    };
    emailVerification = {
      verify: jest
        .fn()
        .mockResolvedValue({ message: 'Email address confirmed.' }),
      resendTo: jest.fn().mockResolvedValue({ message: 'If that address...' }),
    };
    res = { cookie: jest.fn(), clearCookie: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        {
          provide: EmailVerificationService,
          useValue: emailVerification,
        },
        { provide: ConfigService, useValue: { get: () => 'test' } },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  const asResponse = () => res as unknown as Response;

  /**
   * A request as Express hands it over. `originalUrl` is the only thing the
   * cookie path is decided from, because by this point Nest has stripped the
   * prefix and the version off `req.path`.
   */
  const asRequest = (originalUrl: string, user?: unknown) =>
    ({ originalUrl, user }) as unknown as Request & { user: unknown };

  const VERSIONED = `/${API_VERSIONED_PREFIX}/auth`;
  const LEGACY = `/${API_PREFIX}/auth`;

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('passes credentials through and never returns the refresh token in the body', async () => {
    const body = await controller.signIn(
      { email: 'adi@example.com', password: 'pw' },
      asRequest(`${VERSIONED}/signin`),
      asResponse(),
    );

    expect(authService.signIn).toHaveBeenCalledWith('adi@example.com', 'pw');
    expect(body.access_token).toBe('access.jwt');
    expect(JSON.stringify(body)).not.toContain('refresh.jwt');
  });

  const cookieOptions = () =>
    (
      res.cookie.mock.calls[0] as [
        string,
        string,
        { httpOnly: boolean; path: string },
      ]
    )[2];

  it('sets the refresh token as an httpOnly cookie', async () => {
    await controller.signIn(
      { email: 'adi@example.com', password: 'pw' },
      asRequest(`${VERSIONED}/signin`),
      asResponse(),
    );

    const [name, value] = res.cookie.mock.calls[0] as [string, string];
    expect(name).toBe(REFRESH_COOKIE);
    expect(value).toBe('refresh.jwt');
    expect(cookieOptions().httpOnly).toBe(true);
    // Scoped under the auth routes, so ordinary API calls never carry it.
    expect(cookieOptions().path).toBe(VERSIONED);
  });

  describe('the cookie path follows the request', () => {
    // A cookie's Path is matched by prefix against the request path and knows
    // nothing about the unversioned alias, so a cookie pinned to /api/v1/auth
    // is sent on NOTHING a client calling /api/auth/* requests. That client is
    // the deployed Pulse, and the alias exists so it keeps working.
    it('scopes a sign-in on the legacy alias to the legacy path', async () => {
      await controller.signIn(
        { email: 'adi@example.com', password: 'pw' },
        asRequest(`${LEGACY}/signin`),
        asResponse(),
      );

      expect(cookieOptions().path).toBe(LEGACY);
    });

    it('scopes a signup the same way', async () => {
      await controller.signup(
        { email: 'adi@example.com', password: 'password123' },
        asRequest(`${LEGACY}/signup`),
        asResponse(),
      );

      expect(cookieOptions().path).toBe(LEGACY);
    });

    it('keeps a rotation on the path the client refreshed on', async () => {
      // The rotated cookie has to land where the old one was, or the next
      // refresh arrives without it and reads as a dead session.
      await controller.refresh(
        asRequest(`${LEGACY}/refresh`, {
          id: '1',
          refreshToken: 'presented.jwt',
        }) as unknown as Parameters<typeof controller.refresh>[0],
        asResponse(),
      );

      expect(cookieOptions().path).toBe(LEGACY);
    });

    it('does not mistake a path that merely starts with the prefix', async () => {
      await controller.signIn(
        { email: 'adi@example.com', password: 'pw' },
        asRequest('/api/v123/auth/signin'),
        asResponse(),
      );

      expect(cookieOptions().path).toBe(LEGACY);
    });
  });

  it('refresh rotates using the token the guard put on the request', async () => {
    const req = asRequest(`${VERSIONED}/refresh`, {
      id: '1',
      refreshToken: 'presented.jwt',
    });

    await controller.refresh(
      req as unknown as Parameters<typeof controller.refresh>[0],
      asResponse(),
    );

    expect(authService.refresh).toHaveBeenCalledWith('presented.jwt');
    expect(res.cookie).toHaveBeenCalled();
  });

  it('signout revokes the session and clears the cookie at BOTH paths', async () => {
    const req = asRequest(`${VERSIONED}/signout`, {
      id: '1',
      refreshToken: 'presented.jwt',
    });

    await controller.signOut(
      req as unknown as Parameters<typeof controller.signOut>[0],
      asResponse(),
    );

    expect(authService.signOut).toHaveBeenCalledWith('presented.jwt');
    // Both, because a session started before the versioning deploy has its
    // cookie at the other path. Clearing one would leave a cookie naming a
    // token that is now revoked, so every refresh 401s until it expires.
    for (const path of [VERSIONED, LEGACY]) {
      expect(res.clearCookie).toHaveBeenCalledWith(
        REFRESH_COOKIE,
        expect.objectContaining({ path }),
      );
    }
  });

  it('hands the verification token straight to the service', async () => {
    const result = await controller.verifyEmail({ token: 'mailed.token' });

    expect(emailVerification.verify).toHaveBeenCalledWith('mailed.token');
    expect(result.message).toBe('Email address confirmed.');
  });

  it('hands a resend request straight to the service', () => {
    // Not awaited: the route answers before the mail is dealt with, so that
    // how long it takes says nothing about the address. See resendTo.
    controller.resendVerification({ email: 'adi@example.com' });

    expect(emailVerification.resendTo).toHaveBeenCalledWith('adi@example.com');
  });
});
