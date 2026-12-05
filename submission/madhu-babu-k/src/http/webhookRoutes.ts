import express, { Router } from 'express';
import { ServiceError } from '../services/errors';
import type { WebhookService } from '../services/WebhookService';
import { parseWebhookEvent } from '../webhooks/parseWebhookEvent';
import { verifySignature } from '../webhooks/signature';

export function webhookRoutes(service: WebhookService, secret: string): Router {
  const router = Router();

  // Raw body: the signature is checked over the exact bytes, never re-serialised JSON.
  router.post('/webhooks/payment-provider', express.raw({ type: () => true }), (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(rawBody, req.get('X-Signature'), secret)) {
      throw new ServiceError(401, 'INVALID_SIGNATURE', 'Missing or invalid webhook signature');
    }
    const event = parseWebhookEvent(rawBody);
    const outcome = service.handle(event, rawBody.toString('utf8'));
    res.json({ received: true, outcome });
  });

  return router;
}
