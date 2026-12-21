import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Router } from 'express';
import { errorHandler, HttpError } from './http/errors.ts';
import type { ErrorReporter } from './http/errors.ts';
import { createRoutes } from './http/routes.ts';
import type { AuthConfig } from './auth/config.ts';
import { requestDiagnostics } from './http/diagnostics.ts';
import { configureProxy } from './http/proxy.ts';

export function createApp(routes: Router = createRoutes(), reportError?: ErrorReporter, webRoutes?: Router, authConfig?: AuthConfig, diagnostics = false) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.use((_req, res, next) => {
    res.setHeader('X-Request-Id', randomUUID());
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  if (diagnostics) app.use(requestDiagnostics);
  if (authConfig) configureProxy(app, authConfig);
  app.use(express.json({ limit: '100kb', strict: true, inflate: false }));
  app.use('/api', routes);
  // API misses remain JSON errors, even when a Web build is served on this origin.
  app.use('/api', (_req, _res, next) => next(new HttpError('NOT_FOUND')));
  if (webRoutes) app.use(webRoutes);
  app.use((_req, _res, next) => next(new HttpError('NOT_FOUND')));
  app.use(errorHandler(reportError));
  return app;
}
