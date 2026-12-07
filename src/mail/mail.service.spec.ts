import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MailService, Mail } from './mail.service';

const mail = (): Mail => ({
  to: 'adi@example.com',
  subject: 'Confirm your email address',
  text: 'click https://pulse.example.com/verify-email?token=secret-token',
  html: '<a href="https://pulse.example.com/verify-email?token=secret-token">x</a>',
});

describe('MailService', () => {
  const build = async (env: Record<string, string | undefined>) => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MailService,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => env[key] },
        },
      ],
    }).compile();

    return module.get(MailService);
  };

  let fetchSpy: jest.SpiedFunction<typeof globalThis.fetch>;

  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  describe('with no provider configured', () => {
    it('is disabled, sends nothing and touches no network', async () => {
      const service = await build({});

      expect(service.isEnabled).toBe(false);
      await expect(service.send(mail())).resolves.toBe(false);
      // The load-bearing assertion: every dev machine and both suites run
      // this way, and signup calls it. A send that reached out would make the
      // test suite depend on a network and an API key.
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('never logs the body, which carries the token', async () => {
      const service = await build({});
      const logged: string[] = [];
      jest
        .spyOn(service['logger'], 'log')
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });

      await service.send(mail());

      expect(logged.join('\n')).not.toContain('secret-token');
      expect(logged.join('\n')).toContain('adi@example.com');
    });
  });

  describe('with Resend configured', () => {
    const env = {
      RESEND_API_KEY: 're_test_key',
      MAIL_FROM: 'no-reply@pulse.example.com',
    };

    it('posts the message and reports success', async () => {
      fetchSpy.mockResolvedValue(new Response('{}', { status: 200 }));
      const service = await build(env);

      await expect(service.send(mail())).resolves.toBe(true);

      expect(service.isEnabled).toBe(true);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://api.resend.com/emails');
      expect((init!.headers as Record<string, string>).Authorization).toBe(
        'Bearer re_test_key',
      );
      expect(JSON.parse(init!.body as string)).toMatchObject({
        from: 'no-reply@pulse.example.com',
        to: ['adi@example.com'],
        subject: 'Confirm your email address',
      });
    });

    it('reports failure without throwing when the provider refuses', async () => {
      fetchSpy.mockResolvedValue(
        new Response('{"message":"domain not verified"}', { status: 403 }),
      );
      const service = await build(env);
      jest.spyOn(service['logger'], 'error').mockImplementation(() => {});

      // Not a throw: signup already created the account by the time this runs.
      await expect(service.send(mail())).resolves.toBe(false);
    });

    it('reports failure without throwing when the provider is unreachable', async () => {
      fetchSpy.mockRejectedValue(new Error('ENOTFOUND'));
      const service = await build(env);
      jest.spyOn(service['logger'], 'error').mockImplementation(() => {});

      await expect(service.send(mail())).resolves.toBe(false);
    });

    describe('the deadline', () => {
      it('sends an abort signal with every request', async () => {
        // fetch has no default timeout, and signup awaits this call AFTER
        // committing the account: without a deadline, a provider that accepts
        // the connection and then says nothing leaves the person waiting on a
        // response for an account that already exists.
        fetchSpy.mockResolvedValue(new Response('{}', { status: 200 }));
        const service = await build(env);

        await service.send(mail());

        const [, init] = fetchSpy.mock.calls[0];
        expect(init!.signal).toBeInstanceOf(AbortSignal);
      });

      it('gives up rather than hanging, and says it was the deadline', async () => {
        // The error fetch itself raises when an AbortSignal.timeout fires.
        const timeout = new Error('The operation was aborted due to timeout');
        timeout.name = 'TimeoutError';
        fetchSpy.mockRejectedValue(timeout);

        const service = await build(env);
        const error = jest
          .spyOn(service['logger'], 'error')
          .mockImplementation(() => {});

        await expect(service.send(mail())).resolves.toBe(false);

        // Reported as a deadline, not as "could not reach Resend": the two
        // lead to different places, and this one is not lost work — the
        // account exists and resend-verification can mail another link.
        expect(error.mock.calls[0][0]).toContain('did not answer within');
        expect(error.mock.calls[0]).toHaveLength(1);
      });

      it('does not log the body when it times out', async () => {
        const timeout = new Error('aborted');
        timeout.name = 'TimeoutError';
        fetchSpy.mockRejectedValue(timeout);

        const service = await build(env);
        const error = jest
          .spyOn(service['logger'], 'error')
          .mockImplementation(() => {});

        await service.send(mail());

        // Same rule as everywhere else here: the body holds a live token.
        expect(JSON.stringify(error.mock.calls)).not.toContain('token');
      });
    });
  });
});
