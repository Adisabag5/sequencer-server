import { ExecutionContext } from '@nestjs/common';
import { AppleAuthGuard } from './apple-auth.guard';

/**
 * passport-apple's `authenticate` runs `JSON.parse(req.body.user)` with no
 * try/catch, on a form value anyone can post to a public callback. Unguarded
 * that is a SyntaxError thrown out of the guard: a 500 and a logged stack for a
 * request that is merely malformed, which is backwards — a 4xx is the client
 * being told no, a 5xx is our bug.
 */
describe('AppleAuthGuard', () => {
  const contextWith = (body: unknown) => {
    const req = { body };

    return {
      req,
      context: {
        switchToHttp: () => ({ getRequest: () => req }),
      } as ExecutionContext,
    };
  };

  /** Runs only the sanitising half; passport itself is not under test. */
  const sanitise = (body: unknown) => {
    const { req, context } = contextWith(body);
    const guard = new AppleAuthGuard();

    jest
      .spyOn(
        Object.getPrototypeOf(AppleAuthGuard.prototype) as {
          canActivate: () => boolean;
        },
        'canActivate',
      )
      .mockReturnValue(true);

    void guard.canActivate(context);

    return req.body as { user?: unknown };
  };

  afterEach(() => jest.restoreAllMocks());

  it('drops a user field that is not parseable JSON', () => {
    expect(sanitise({ user: '{not json', code: 'abc' })).toEqual({
      code: 'abc',
    });
  });

  it('drops a user field that parses to something other than an object', () => {
    // `JSON.parse('7')` succeeds, and passport would assign a number where the
    // strategy reads `.name` off it.
    expect(sanitise({ user: '7' })).toEqual({});
  });

  it('drops an empty user field', () => {
    expect(sanitise({ user: '' })).toEqual({});
  });

  it('keeps a well-formed one, which is the whole point of the field', () => {
    const user = JSON.stringify({ name: { firstName: 'Adi' } });

    expect(sanitise({ user })).toEqual({ user });
  });

  it('leaves a body with no user field alone', () => {
    expect(sanitise({ code: 'abc', state: 'xyz' })).toEqual({
      code: 'abc',
      state: 'xyz',
    });
  });

  it('copes with no body at all', () => {
    expect(() => sanitise(undefined)).not.toThrow();
  });
});
