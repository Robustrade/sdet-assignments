import express, { Router } from 'express';
import { ServiceError } from '../services/errors';
import { parseWebhookEvent } from '../webhooks/parseWebhookEvent';
import { verifySignature } from '../webhooks/signature';

export function webhookRoutes(secret: string): Router {
  const router = Router();

  // Raw body: the signature is checked over the exact bytes, never re-serialised JSON.
  router.post('/webhooks/payment-provider', express.raw({ type: () => true }), (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(rawBody, req.get('X-Signature'), secret)) {
      throw new ServiceError(401, 'INVALID_SIGNATURE', 'Missing or invalid webhook signature');
    }
    parseWebhookEvent(rawBody);
    res.json({ received: true, outcome: 'ignored' }); // applying events: Step 10
  });

  return router;
}
