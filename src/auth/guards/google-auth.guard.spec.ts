import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { GoogleAuthGuard } from './google-auth.guard';
import { OAUTH_REFRESH_PATH_COOKIE } from '../cookies';
import { API_PREFIX } from '../../config/api-prefix';

/**
 * The guard is the only hook that runs on the request that *starts* a Google
 * sign-in: the strategy redirects from inside the parent's canActivate, so the
 * controller's handler for that route never runs at all. That is why the note
 * about which API base the client called is taken here.
 */
describe('GoogleAuthGuard', () => {
  let guard: GoogleAuthGuard;
  let res: Response;
  /** Held apart from `res`, so the assertions are not on an unbound method. */
  let cookie: jest.Mock;

  /** passport's own work, which this test has no business doing. */
  const parent = () =>
    Object.getPrototypeOf(GoogleAuthGuard.prototype) as {
      canActivate: (context: ExecutionContext) => boolean;
    };

  const contextFor = (originalUrl: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ originalUrl, cookies: {} }) as unknown as Request,
        getResponse: () => res,
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest.spyOn(parent(), 'canActivate').mockReturnValue(true);

    cookie = jest.fn();
    res = { cookie, clearCookie: jest.fn() } as unknown as Response;
    guard = new GoogleAuthGuard({
      get: (key: string) => (key === 'NODE_ENV' ? 'test' : undefined),
    } as unknown as ConfigService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('records the client s API base when the sign-in starts', () => {
    void guard.canActivate(contextFor(`/${API_PREFIX}/auth/google`));

    expect(cookie).toHaveBeenCalledWith(
      OAUTH_REFRESH_PATH_COOKIE,
      `/${API_PREFIX}/auth`,
      expect.anything(),
    );
  });

  /**
   * Load-bearing: the callback's path is Google console configuration, so
   * recording it would overwrite the client's real answer with the wrong one
   * moments before it is read.
   */
  it('records nothing on the callback', () => {
    void guard.canActivate(
      contextFor(`/${API_PREFIX}/v1/auth/google/callback?code=x&state=y`),
    );

    expect(cookie).not.toHaveBeenCalled();
  });

  it('still hands the request to passport either way', () => {
    const superCanActivate = jest.spyOn(parent(), 'canActivate');

    void guard.canActivate(contextFor(`/${API_PREFIX}/auth/google`));
    void guard.canActivate(contextFor(`/${API_PREFIX}/auth/google/callback`));

    expect(superCanActivate).toHaveBeenCalledTimes(2);
  });
});
