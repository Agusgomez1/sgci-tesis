import { Router } from 'express';
import { requireSession } from '../auth/http.ts';
import type { Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { SummaryService } from './service.ts';

export function createSummaryRoutes(auth: AuthService): Router {
  const router = Router();
  const service = new SummaryService(auth.pool);
  router.get('/summary', requireSession(auth, 'summary.read'), async (req, res) => {
    res.json({ summary: await service.get(res.locals.principal as Principal, req.query) });
  });
  return router;
}
