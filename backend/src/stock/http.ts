import { Router } from 'express';
import { requireSession } from '../auth/http.ts';
import type { Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { HttpError } from '../http/errors.ts';
import { StockService } from './service.ts';

export function createStockRoutes(auth: AuthService): Router {
  const router = Router();
  const service = new StockService(auth.pool);
  router.use('/stock', requireSession(auth, 'stock.adjust'), (req, _res, next) => {
    if (req.method === 'POST' && (!req.is('application/json') || Object.keys(req.query).length)) throw new HttpError('INVALID_INPUT');
    next();
  });
  router.post('/stock/products/:id/adjustments', async (req, res) => {
    res.status(201).json({ review: await service.review(res.locals.principal as Principal, req.params.id, req.body) });
  });
  router.get('/stock/adjustments/:id', async (req, res) => {
    if (Object.keys(req.query).length) throw new HttpError('INVALID_INPUT');
    res.json({ review: await service.getReview(res.locals.principal as Principal, req.params.id) });
  });
  router.post('/stock/adjustments/:id/confirm', async (req, res) => {
    res.json({ review: await service.confirm(res.locals.principal as Principal, req.params.id, req.body) });
  });
  router.get('/stock/movements', async (req, res) => {
    res.json(await service.globalHistory(res.locals.principal as Principal, req.query));
  });
  router.get('/stock/products/:id/movements', async (req, res) => {
    res.json(await service.history(res.locals.principal as Principal, req.params.id, req.query));
  });
  return router;
}
