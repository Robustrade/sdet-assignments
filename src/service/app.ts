import crypto from 'crypto';
import express, { Request, Response } from 'express';
import { BillingService } from './billingService';
import { DomainValidationError } from './planStratrgy';
import { InvalidTransitionError } from './stateMachine';

export function createApp(billingService: BillingService, webhookSecret: string) {
  const app = express();

  app.use(
    express.json({
      verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  app.post('/subscriptions', async (req: Request, res: Response) => {
    try {
      const sub = await billingService.createSubscription(req.body);
      res.status(201).json(sub);
    } catch (err) {
      if (err instanceof DomainValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.get('/subscriptions/:id', (req: Request, res: Response) => {
    const sub = billingService.getSubscription(req.params.id);
    if (!sub) {
      res.status(404).json({ error: 'Subscription not found' });
      return;
    }
    res.status(200).json(sub);
  });

  app.post('/subscriptions/:id/cancel', (req: Request, res: Response) => {
    try {
      const sub = billingService.cancelSubscription(req.params.id);
      res.status(200).json(sub);
    } catch (err) {
      if (err instanceof DomainValidationError) {
        res.status(404).json({ error: err.message });
        return;
      }
      if (err instanceof InvalidTransitionError) {
        res.status(409).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.post('/webhooks/payment-provider', (req: Request & { rawBody?: Buffer }, res: Response) => {
    const signature = req.header('X-Provider-Signature');
    if (!signature || !req.rawBody) {
      res.status(401).json({ error: 'Missing webhook signature' });
      return;
    }

    const expectedSig = crypto
      .createHmac('sha256', webhookSecret)
      .update(req.rawBody)
      .digest('hex');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      res.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }

    const { event_id, type, subscription_id, invoice_id, amount, currency } = req.body ?? {};
    if (
      !event_id ||
      !type ||
      !subscription_id ||
      !invoice_id ||
      typeof amount !== 'number' ||
      !currency
    ) {
      res.status(400).json({ error: 'Malformed webhook payload' });
      return;
    }

    try {
      const result = billingService.processWebhook(req.body);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof DomainValidationError) {
        res.status(404).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return app;
}