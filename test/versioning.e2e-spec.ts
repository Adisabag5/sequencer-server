import { Test, TestingModule } from '@nestjs/testing';
import {
  INestApplication,
  VersioningType,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import type { Request, Response, NextFunction } from 'express';
import { AppController } from './../src/app.controller';
import { AppService } from './../src/app.service';
import { HealthController } from './../src/health/health.controller';
import {
  API_PREFIX,
  API_VERSION,
  API_VERSIONED_PREFIX,
} from './../src/config/api-prefix';
import { buildOpenApiDocument } from './../src/config/swagger';

/**
 * Pins the versioning wiring, which is the kind of thing that breaks silently:
 * a route that quietly stops answering on one of its two paths looks exactly
 * like a working server until the client that used the other one calls.
 */
describe('API versioning (e2e)', () => {
  let app: INestApplication<App>;

  /** Mirrors main.ts: the prefix, then versioning, in that order. */
  const bootstrapLike = async (
    configure?: (app: NestExpressApplication) => void,
  ) => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [AppController, HealthController],
      providers: [
        AppService,
        {
          provide: getDataSourceToken(),
          useValue: { query: () => Promise.resolve([{ 1: 1 }]) },
        },
      ],
    })
      .overrideProvider(DataSource)
      .useValue({ query: () => Promise.resolve([{ 1: 1 }]) })
      .compile();

    const created =
      moduleFixture.createNestApplication<NestExpressApplication>();
    created.setGlobalPrefix(API_PREFIX);
    created.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: [API_VERSION, VERSION_NEUTRAL],
    });
    configure?.(created);
    await created.init();

    return created;
  };

  afterEach(async () => {
    await app?.close();
  });

  describe('every route answers on both paths', () => {
    beforeEach(async () => {
      app = await bootstrapLike();
    });

    it('serves health at /api/v1/health', async () => {
      const response = await request(app.getHttpServer())
        .get(`/${API_VERSIONED_PREFIX}/health`)
        .expect(200);

      expect(response.body).toMatchObject({ status: 'ok', database: 'up' });
      expect(
        typeof (response.body as { uptimeSeconds: number }).uptimeSeconds,
      ).toBe('number');
    });

    it('still serves health unversioned at /api/health, where monitoring points', async () => {
      const response = await request(app.getHttpServer())
        .get(`/${API_PREFIX}/health`)
        .expect(200);

      expect(response.body).toMatchObject({ status: 'ok', database: 'up' });
    });

    it('serves the root route on both paths', async () => {
      await request(app.getHttpServer())
        .get(`/${API_VERSIONED_PREFIX}`)
        .expect(200)
        .expect('Hello World!');

      await request(app.getHttpServer())
        .get(`/${API_PREFIX}`)
        .expect(200)
        .expect('Hello World!');
    });

    it('404s a version that does not exist', () => {
      return request(app.getHttpServer())
        .get(`/${API_PREFIX}/v9/health`)
        .expect(404);
    });

    it('404s a versioned path outside the prefix', () => {
      return request(app.getHttpServer()).get('/v1/health').expect(404);
    });
  });

  describe('the CLIENT_DIST fallback', () => {
    /**
     * The fallback next()s anything under the API prefix. /api/v1/* is under it,
     * so versioned routes must still reach the router rather than being handed
     * index.html — a 200 with HTML in it instead of JSON is a particularly
     * confusing way for an API to fail.
     */
    beforeEach(async () => {
      app = await bootstrapLike((created) => {
        created.use((req: Request, res: Response, next: NextFunction) => {
          if (req.method !== 'GET' || req.path.startsWith(`/${API_PREFIX}`)) {
            return next();
          }

          return res.type('html').send('<!doctype html><title>Pulse</title>');
        });
      });
    });

    it('does not swallow /api/v1/*', async () => {
      const response = await request(app.getHttpServer())
        .get(`/${API_VERSIONED_PREFIX}/health`)
        .expect(200);

      expect(response.headers['content-type']).toContain('application/json');
      expect(response.body).toMatchObject({ database: 'up' });
    });

    it('still serves the client for a non-API GET', async () => {
      const response = await request(app.getHttpServer())
        .get('/beats')
        .expect(200);

      expect(response.headers['content-type']).toContain('text/html');
    });
  });

  describe('the OpenAPI document', () => {
    beforeEach(async () => {
      app = await bootstrapLike();
    });

    it('documents the versioned paths, not the transitional alias', () => {
      const paths = Object.keys(buildOpenApiDocument(app).paths);

      // Both paths answer; only one is worth building against, and listing
      // every endpoint twice would make the page harder to read than no page.
      expect(paths).toContain(`/${API_VERSIONED_PREFIX}/health`);
      expect(paths).toContain(`/${API_VERSIONED_PREFIX}`);
      expect(paths).not.toContain(`/${API_PREFIX}/health`);
      expect(paths).not.toContain(`/${API_PREFIX}`);
    });
  });
});
