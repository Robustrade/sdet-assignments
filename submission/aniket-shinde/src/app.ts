import express, { NextFunction, Request, Response } from 'express';
import { BillingService, HttpError } from './billingService';

type Handler = (req: Request, res: Response) => Promise<void> | void;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve().then(() => fn(req, res)).catch(next);

export function createApp(service: BillingService) {
  const app = express();

  app.post('/subscriptions', express.json(), wrap(async (req, res) => {
    const { body, replayed } = await service.createSubscription(req.body, req.header('Idempotency-Key'));
    if (replayed) res.set('Idempotent-Replayed', 'true');
    res.status(201).json(body);
  }));
  app.get('/subscriptions/:id', wrap((req, res) => { res.json(service.getSubscription(req.params.id)); }));
  app.post('/subscriptions/:id/cancel', wrap((req, res) => { res.json(service.cancel(req.params.id)); }));
  // Test hook standing in for the billing scheduler (trial end / renewal / dunning retry).
  app.post('/internal/subscriptions/:id/run-billing', wrap(async (req, res) => { res.json(await service.runBilling(req.params.id)); }));

  app.post('/internal/reconcile', wrap(async (_req, res) => { res.json(await service.reconcile()); }));

  // Raw body is required: the signature is computed over the exact bytes received.
  app.post('/webhooks/payment-provider', express.text({ type: () => true }), wrap(async (req, res) => {
    const raw = typeof req.body === 'string' ? req.body : '';
    res.json(await service.handleWebhook(raw, req.header('X-Provider-Signature')));
  }));

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'malformed_json' } });
    res.status(500).json({ error: { code: 'internal_error', message: String(err?.message ?? err) } });
  });
  return app;
}
