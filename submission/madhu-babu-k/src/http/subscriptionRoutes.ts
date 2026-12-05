import express, { Router } from 'express';
import type { SubscriptionService } from '../services/SubscriptionService';
import { errorBody } from './errors';
import { parseCreateSubscription } from './validate';

export function subscriptionRoutes(service: SubscriptionService): Router {
  const router = Router();
  // JSON parsing per route, so the webhook route still sees its raw body.
  router.post('/subscriptions', express.json({ strict: false }), async (req, res) => {
    res.status(201).json(await service.create(parseCreateSubscription(req.body)));
  });

  router.get('/subscriptions/:id', (req, res) => {
    const view = service.get(req.params.id);
    if (!view) {
      res.status(404).json(errorBody('SUBSCRIPTION_NOT_FOUND', `Subscription ${req.params.id} not found`));
      return;
    }
    res.json(view);
  });

  router.post('/subscriptions/:id/cancel', (req, res) => {
    res.json(service.cancel(req.params.id));
  });

  return router;
}
