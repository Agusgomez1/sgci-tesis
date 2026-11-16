import { Router } from 'express';
import { requireSession } from '../auth/http.ts';
import type { AuthService } from '../auth/service.ts';
import { HttpError } from '../http/errors.ts';
import { CashierService, cashierId } from './service.ts';

export function createCashierRoutes(auth: AuthService): Router {
  const router = Router();
  const service = new CashierService(auth.pool);
  router.use('/cashiers', requireSession(auth, 'users.manage'));
  router.get('/cashiers', async (req, res) => {
    if (Object.keys(req.query).some(key => key !== 'after')) throw new HttpError('INVALID_INPUT');
    res.json(await service.list(req.query.after));
  });
  router.get('/cashiers/:id', async (req, res) => {
    res.json({ cashier: await service.get(cashierId(req.params.id)) });
  });
  router.use('/cashiers', (req, _res, next) => {
    if (req.method === 'POST' && !req.is('application/json')) throw new HttpError('INVALID_INPUT');
    next();
  });
  router.post('/cashiers', async (req, res) => { res.status(201).json({ cashier: await service.create(req.body) }); });
  router.post('/cashiers/:id/identity', async (req, res) => {
    res.json({ cashier: await service.edit(cashierId(req.params.id), req.body) });
  });
  router.post('/cashiers/:id/activation', async (req, res) => {
    res.json({ cashier: await service.setActive(cashierId(req.params.id), req.body) });
  });
  router.post('/cashiers/:id/password', async (req, res) => {
    res.json({ cashier: await service.resetPassword(cashierId(req.params.id), req.body) });
  });
  return router;
}
