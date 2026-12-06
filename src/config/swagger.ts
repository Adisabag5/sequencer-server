import { INestApplication, Logger } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { API_PREFIX, API_VERSIONED_PREFIX } from './api-prefix';
import { NodeEnv } from './env.validation';
import { REFRESH_COOKIE } from '../auth/cookies';

/**
 * Where Swagger UI is mounted. Derived from API_PREFIX rather than spelled out,
 * for the same reason the refresh cookie's Path is: one source for the prefix.
 *
 * Deliberately *not* versioned. These routes are registered straight on the
 * Express adapter and never reach Nest's router, so enableVersioning does not
 * apply to them and there is nothing to version — while the page itself
 * documents whichever versions the router knows about. It must stay inside
 * API_PREFIX, though: the CLIENT_DIST fallback serves index.html for any GET
 * outside the prefix, so a docs path above it would render the Angular app.
 */
export const DOCS_PATH = `${API_PREFIX}/docs`;

/** The OpenAPI name of the Bearer scheme, referenced by @ApiBearerAuth(). */
export const BEARER_SCHEME = 'access-token';

/** The OpenAPI name of the refresh-cookie scheme, for @ApiCookieAuth(). */
export const REFRESH_COOKIE_SCHEME = 'refresh-cookie';

/**
 * Builds the OpenAPI document. Exported separately from setupSwagger so a test
 * or a script can assert against the document without starting an HTTP server.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('sequencer-server')
    .setDescription(
      'The API behind Pulse. Every route lives under /api/v1, and also still ' +
        'answers on its unversioned /api path while Pulse is moved over — the ' +
        'paths below are the ones to build against. Everything is protected ' +
        'unless marked otherwise: sign in, then paste the access_token into ' +
        'Authorize to call an endpoint from this page.',
    )
    .setVersion('0.0.1')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'The short-lived access token from POST /api/v1/auth/signin — the ' +
          'value of access_token, without the "Bearer " prefix.',
      },
      BEARER_SCHEME,
    )
    .addCookieAuth(
      REFRESH_COOKIE,
      {
        type: 'apiKey',
        in: 'cookie',
        description:
          'The httpOnly refresh cookie, scoped to /api/v1/auth and set by ' +
          'signin/signup. The browser sends it on its own; Try it out cannot ' +
          'set it, because JavaScript cannot read or write an httpOnly cookie.',
      },
      REFRESH_COOKIE_SCHEME,
    )
    .addTag('app', 'Liveness of the HTTP layer alone.')
    .addTag(
      'health',
      'What monitoring polls. Public, and a real DB round trip. Also answers ' +
        'unversioned at /api/health, which is where monitoring should point: a ' +
        'checker following the version would break on the day v2 lands.',
    )
    .addTag('auth', 'Signup, signin, refresh-token rotation and signout.')
    .addTag('profiles', 'The public-facing identity of a user. Token required.')
    .addTag('collections', "A user's folders of beats.")
    .addTag('beats', 'Saved patterns. `data` is stored opaquely for Pulse.')
    .addTag(
      'user',
      'Administrative account CRUD. ADMIN-only, and Pulse never calls it — ' +
        'the app reads its own user through /auth and /profiles.',
    )
    .build();

  return dropAliasPaths(SwaggerModule.createDocument(app, config));
}

/**
 * Removes the unversioned alias of a path the document already carries at v1.
 *
 * VERSION_NEUTRAL in main.ts's defaultVersion means every route answers twice —
 * once at /api/v1/beats and once at /api/beats — and the scanner faithfully
 * documents both. Faithful, and useless to build against: every endpoint would
 * appear twice in the UI with identical bodies and no indication of which to
 * call. The description says the alias exists and is going away; the paths list
 * the one shape to write new code against.
 *
 * Only a path whose versioned twin is present is dropped, so a route that is
 * deliberately version-neutral and has no v1 form still shows up. When the
 * alias is retired this function has nothing left to remove and can go with it.
 */
function dropAliasPaths(document: OpenAPIObject): OpenAPIObject {
  const versioned = `/${API_VERSIONED_PREFIX}`;
  const unversioned = `/${API_PREFIX}`;

  const paths = Object.fromEntries(
    Object.entries(document.paths).filter(
      ([path]) =>
        path.startsWith(versioned) ||
        !(versioned + path.slice(unversioned.length) in document.paths),
    ),
  );

  return { ...document, paths };
}

/**
 * Mounts Swagger UI at /api/docs — in development and test only.
 *
 * Fails closed the way CORS does: the docs are served on an explicit
 * development/test value rather than on "anything that isn't production", so an
 * unrecognised NODE_ENV publishes nothing. A complete map of every endpoint and
 * payload shape is a gift to anyone probing the box, and the value of having it
 * is while building.
 *
 * Two things that look like they should get in the way, and don't:
 *
 * - The global JwtAuthGuard doesn't apply. SwaggerModule.setup registers its
 *   routes straight on the Express adapter, so they never pass through Nest's
 *   router — which is where guards, pipes and interceptors run. No @Public()
 *   needed, and no way to add one.
 * - The CLIENT_DIST index.html fallback doesn't swallow it, because that
 *   middleware calls next() for anything under `/${API_PREFIX}` and /api/docs
 *   is under it. This is also why DOCS_PATH must stay inside the prefix.
 */
export function setupSwagger(app: INestApplication, nodeEnv: NodeEnv): boolean {
  if (nodeEnv !== NodeEnv.Development && nodeEnv !== NodeEnv.Test) return false;

  SwaggerModule.setup(DOCS_PATH, app, buildOpenApiDocument(app), {
    // Keeps a pasted token across a page reload, so Try it out survives the
    // edit-refresh loop this is meant to be used in.
    swaggerOptions: { persistAuthorization: true },
  });

  Logger.log(
    `OpenAPI docs at /${DOCS_PATH} (raw document at /${DOCS_PATH}-json)`,
    'Swagger',
  );

  return true;
}
