import { Router } from 'express';
import { requireSession } from '../auth/http.ts';
import type { Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { HttpError } from '../http/errors.ts';
import { ExpenseService } from './service.ts';

export function createExpenseRoutes(auth: AuthService): Router {
  const router = Router();
  const service = new ExpenseService(auth.pool);
  router.use('/expenses', requireSession(auth, 'expenses.read'));
  router.get('/expenses', async (req, res) => {
    res.json(await service.list(res.locals.principal as Principal, req.query));
  });
  router.get('/expenses/:id', async (req, res) => {
    if (Object.keys(req.query).length) throw new HttpError('INVALID_INPUT');
    res.json({ expense: await service.get(res.locals.principal as Principal, req.params.id) });
  });
  router.use('/expenses', (req, _res, next) => {
    if (req.method === 'POST' && (!req.is('application/json') || Object.keys(req.query).length)) throw new HttpError('INVALID_INPUT');
    next();
  });
  router.post('/expenses', async (req, res) => {
    res.status(201).json({ expense: await service.create(res.locals.principal as Principal, req.body) });
  });
  router.post('/expenses/:id/void', async (req, res) => {
    res.json({ expense: await service.void(res.locals.principal as Principal, req.params.id, req.body) });
  });
  return router;
}
