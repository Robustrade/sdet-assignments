import { Router } from 'express';
import type { BillingService } from '../services/BillingService';

export function billingRoutes(service: BillingService): Router {
  const router = Router();
  router.post('/internal/billing/run', async (_req, res) => {
    res.json(await service.run());
  });
  return router;
}
