import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { resolveClientIp } from '../common/client-ip';
import { AllExceptionsFilter } from '../common/error.filter';
import { mapException } from '../common/error-mapping';
import { withPathParameters } from '../common/openapi-path-params';
import type { Core } from './core';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const isUpload = (req: Request): boolean => req.method === 'POST' && /^\/api\/pages\/[^/]+\/files\/?$/.test(req.path);

export const buildOpenApi = (app: INestApplication) =>
  withPathParameters(
    cleanupOpenApiDoc(
      SwaggerModule.createDocument(
        app,
        new DocumentBuilder()
          .setTitle('Collaborative documents API')
          .setDescription('REST API. Real-time editing runs over Socket.IO (see the README for the protocol).')
          .setVersion('1.0.0')
          .addBearerAuth()
          .build(),
      ),
    ),
  );

/** HTTP behaviour shared by the real server and every test app, so tests exercise what production runs. */
export const configureApp = (app: INestApplication, core: Core): void => {
  const { env } = core;
  const server = app.getHttpAdapter().getInstance() as express.Express;
  server.disable('x-powered-by');
  server.set('trust proxy', false); // client addresses come from our own trusted-proxy logic

  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.clientIp = resolveClientIp({ socketAddress: req.socket.remoteAddress, forwardedFor: req.headers['x-forwarded-for'] }, core.proxies);
    next();
  });

  const apiHelmet = helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } });
  const docsHelmet = helmet({ contentSecurityPolicy: false });
  app.use((req: Request, res: Response, next: NextFunction) => (req.path.startsWith('/docs') ? docsHelmet : apiHelmet)(req, res, next));

  const allowed = new Set(env.CORS_ORIGINS);
  app.enableCors({
    origin: (origin: string | undefined, cb: (e: Error | null, ok?: boolean) => void) => cb(null, origin === undefined || allowed.has(origin)),
    credentials: true,
    maxAge: 600,
  });

  app.use(cookieParser());

  // A body must be JSON: refusing other types also blocks simple cross-site form posts.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const hasBody = BODY_METHODS.has(req.method) && (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined);
    if (hasBody && !isUpload(req) && !req.is('application/json')) { // an upload's type is checked after authentication, by the route itself
      const m = mapException({ type: 'charset.unsupported' });
      res.status(m.status).json(m.body);
      return;
    }
    next();
  });
  const rawImage = express.raw({ type: IMAGE_TYPES, limit: env.UPLOAD_MAX_BYTES });
  app.use((req: Request, res: Response, next: NextFunction) => (isUpload(req) ? rawImage(req, res, next) : express.json({ limit: env.BODY_LIMIT_BYTES, strict: true })(req, res, next)));
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const m = mapException(err);
    res.status(m.status).json(m.body);
    return undefined;
  });

  app.setGlobalPrefix('api', { exclude: ['docs', 'docs-json'] });
  app.useGlobalFilters(new AllExceptionsFilter());
  SwaggerModule.setup('docs', app, buildOpenApi(app), { jsonDocumentUrl: 'docs-json' });
};
