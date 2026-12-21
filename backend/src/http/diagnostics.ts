import type { RequestHandler } from 'express';

export const logEvent = (fields: Record<string, string | number | boolean | null>) =>
  console.info(JSON.stringify({ time: new Date().toISOString(), ...fields }));

// Express supplies the registered route template. Never use the URL, params or query.
export const requestDiagnostics: RequestHandler = (req, res, next) => {
  const start = performance.now();
  res.once('close', () => {
    const route: unknown = req.route?.path;
    logEvent({
      event: 'http', requestId: String(res.getHeader('X-Request-Id')),
      method: ['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(req.method) ? req.method : 'OTHER',
      route: typeof route === 'string' ? route : 'unmatched',
      status: res.writableFinished ? res.statusCode : null,
      result: res.writableFinished ? res.locals.diagnosticCode ?? 'completed' : 'interrupted',
      durationMs: Math.round((performance.now()-start)*10)/10,
    });
  });
  next();
};
