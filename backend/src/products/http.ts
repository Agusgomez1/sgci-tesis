import { Router } from 'express';
import { requireSession } from '../auth/http.ts';
import type { Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { HttpError } from '../http/errors.ts';
import { ProductService } from './service.ts';

export function createProductRoutes(auth: AuthService): Router {
  const router = Router();
  const service = new ProductService(auth.pool);
  router.use('/products', requireSession(auth));
  for (const [path, lowStock] of [['/products', false], ['/products/low-stock', true]] as const) {
    router.get(path, async (req, res) => {
      res.json(await service.listPage(res.locals.principal as Principal, req.query, lowStock));
    });
  }
  router.get('/products/by-barcode', async (req, res) => {
    if (Object.keys(req.query).some(key => key !== 'barcode')) throw new HttpError('INVALID_INPUT');
    res.json({ product: await service.lookupBarcode(res.locals.principal as Principal, req.query.barcode) });
  });
  router.get('/products/search', async (req, res) => {
    res.json(await service.search(res.locals.principal as Principal, req.query));
  });
  router.get('/products/:id', async (req, res) => {
    res.json({ product: await service.get(res.locals.principal as Principal, req.params.id) });
  });
  router.use('/products', (req, _res, next) => {
    if (req.method === 'POST' && !req.is('application/json')) throw new HttpError('INVALID_INPUT');
    next();
  });
  router.post('/products', async (req, res) => {
    res.status(201).json({ product: await service.create(res.locals.principal as Principal, req.body) });
  });
  router.post('/products/:id/details', async (req, res) => {
    res.json({ product: await service.edit(res.locals.principal as Principal, req.params.id, req.body) });
  });
  router.post('/products/:id/activation', async (req, res) => {
    res.json({ product: await service.setActive(res.locals.principal as Principal, req.params.id, req.body) });
  });
  return router;
}
