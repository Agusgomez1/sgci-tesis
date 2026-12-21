import { Router } from 'express';
import { requireSession } from '../auth/http.ts';
import type { Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { HttpError } from '../http/errors.ts';
import { SaleService } from './service.ts';
import { CashService } from './cash.ts';
import { SaleResolutionService } from './resolution.ts';
import { RefundService } from './refund.ts';

export type SaleReader = {readSale(actor:Principal,id:string,query?:Record<string,unknown>):ReturnType<SaleService['get']>};

export function createSaleRoutes(auth: AuthService, fiscal?: SaleReader): Router {
  const router = Router();
  const service = new SaleService(auth.pool);
  const present = (principal: Principal,sale: Awaited<ReturnType<SaleService['get']>>) =>
    fiscal ? fiscal.readSale(principal,sale.id) : sale;
  const cash = new CashService(auth.pool);
  const resolution = new SaleResolutionService(auth.pool);
  const refunds = new RefundService(auth.pool);
  router.use('/sales', requireSession(auth), (req, _res, next) => {
    if (req.method === 'POST' && (!req.is('application/json') || Object.keys(req.query).length)) throw new HttpError('INVALID_INPUT');
    next();
  });
  router.post('/sales', async (req, res) => {
    res.status(201).json({ sale: await present(res.locals.principal,await service.create(res.locals.principal as Principal, req.body)) });
  });
  router.get('/sales', async (req, res) => {
    res.json(await service.list(res.locals.principal as Principal, req.query));
  });
  router.get('/sales/:id', async (req, res) => {
    const sale = fiscal ? await fiscal.readSale(res.locals.principal,req.params.id,req.query)
      : await service.get(res.locals.principal as Principal,req.params.id,req.query);
    res.json({sale});
  });
  router.post('/sales/:id/preparation', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await service.edit(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/review', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await service.review(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/cash-payment', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await cash.start(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/cash-payment/receive', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await cash.receive(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/cancel', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await resolution.cancel(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/resolve', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await resolution.confirm(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/refund', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await refunds.record(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  router.post('/sales/:id/cancel-refunded', async (req, res) => {
    res.json({ sale: await present(res.locals.principal,await resolution.cancelRefunded(res.locals.principal as Principal, req.params.id, req.body)) });
  });
  return router;
}
