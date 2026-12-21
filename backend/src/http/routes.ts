import { Router } from 'express';

export function createRoutes(ping?: () => Promise<unknown>): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  if (ping) {
    let probe: Promise<boolean> | undefined;
    let validUntil = 0;
    router.get('/ready', async (_req, res) => {
      if (!probe || performance.now() >= validUntil) {
        validUntil = Infinity;
        probe = Promise.resolve().then(ping).then(() => true, () => false)
          .finally(() => { validUntil = performance.now() + 1000; });
      }
      const available = await probe;
      if (!available) res.locals.diagnosticCode = 'DATABASE_UNAVAILABLE';
      res.status(available ? 200 : 503).json({ database: available ? 'ready' : 'unavailable' });
    });
  }
  return router;
}
