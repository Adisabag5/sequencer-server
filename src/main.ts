import { NestFactory, Reflector } from '@nestjs/core';
import {
  ClassSerializerInterceptor,
  ValidationPipe,
  VersioningType,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { corsOriginChecker } from './config/cors';
import { NodeEnv } from './config/env.validation';
import { API_PREFIX, API_VERSION } from './config/api-prefix';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { MAX_REQUEST_BODY_BYTES } from './config/payload';
import { setupSwagger } from './config/swagger';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  // Express defaults to 100kb, well under the 256 KB a beat's data may be. Below
  // the documented cap, body-parser refuses the request before any handler runs
  // and BeatService's own size check can never be reached.
  app.useBodyParser('json', { limit: MAX_REQUEST_BODY_BYTES });

  app.use(cookieParser());

  // See TRUST_PROXY in env.validation.ts: this is what makes req.ip the real
  // caller behind a reverse proxy, and therefore what rate limiting counts.
  const trustProxy = config.get<number>('TRUST_PROXY');
  if (trustProxy) app.set('trust proxy', Number(trustProxy));

  // Everything the server answers lives under /api. Without it, the Angular
  // route /auth and the API's /auth/* endpoints share a path: they only avoid
  // each other today because the page is a GET and the endpoints are POSTs,
  // and the first GET added under /auth would shadow the sign-in page.
  app.setGlobalPrefix(API_PREFIX);

  // URI versioning, so a breaking change to a shape can ship as /api/v2/beats
  // beside /api/v1/beats instead of replacing it under a running client.
  //
  // defaultVersion carries both the version and VERSION_NEUTRAL, which is what
  // makes this retroactive without a flag day: every controller is v1 without a
  // single @Controller({ version }) anywhere, and every route also keeps
  // answering on its old unversioned path. A Pulse tab left open across the
  // deploy therefore keeps working, which a bare defaultVersion would not allow
  // — it would move every path at once and 404 the running client.
  //
  // The alias is a transition, not the design: it goes away once Pulse calls
  // /api/v1 and nothing else is pointed at the old paths.
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: [API_VERSION, VERSION_NEUTRAL],
  });

  app.enableCors({
    origin: corsOriginChecker(
      config.get<string>('CORS_ORIGIN')!,
      config.get<NodeEnv>('NODE_ENV')!,
    ),
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  // One shape for every error, and one place that decides what leaves the
  // building. Registered here rather than as an APP_FILTER provider so the
  // ordering next to the pipe and interceptor is visible in one read.
  app.useGlobalFilters(new AllExceptionsFilter());

  // Development and test only — see config/swagger.ts for why, and for the two
  // traps that look like they should get in the way of /api/docs and don't.
  // Mounted before the client fallback so the docs route is registered ahead of
  // it; the fallback would pass /api/docs through regardless, since it next()s
  // everything under the API prefix.
  setupSwagger(app, config.get<NodeEnv>('NODE_ENV')!);

  serveClientIfBuilt(app, config);

  // Let Nest close the DB pool and in-flight requests when the process manager
  // sends SIGTERM, instead of dropping them mid-flight on every deploy.
  app.enableShutdownHooks();

  await app.listen(process.env.PORT ?? 3000);
}

/**
 * Serve the built Angular app from the same origin, when CLIENT_DIST points at
 * a build. Unset — which is every dev machine and both test suites — the server
 * stays API-only and behaves exactly as before.
 *
 * The fallback is what makes deep links work: the browser asking for /auth or
 * /beats directly must get index.html so the router can take over, while
 * anything under the API prefix and any real file is left alone.
 */
function serveClientIfBuilt(
  app: NestExpressApplication,
  config: ConfigService,
): void {
  const configured = config.get<string>('CLIENT_DIST');
  if (!configured) return;

  const dist = resolve(configured);
  const indexHtml = join(dist, 'index.html');

  if (!existsSync(indexHtml)) {
    // Loud, because the alternative is a site that 404s every page and looks
    // like a routing bug rather than a missing build.
    throw new Error(
      `CLIENT_DIST is set but ${indexHtml} does not exist. Build the frontend, or unset CLIENT_DIST to run API-only.`,
    );
  }

  app.useStaticAssets(dist, { index: false });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith(`/${API_PREFIX}`)) {
      return next();
    }

    return res.sendFile(indexHtml);
  });
}

void bootstrap();
