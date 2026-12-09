import express, { NextFunction, Request, Response } from 'express';
import type { PaymentProvider } from '../payments/PaymentProvider';
import type { SubscriptionRow } from '../persistence/rows';
import type { Db } from '../persistence/schema';
import { BillingService } from '../services/BillingService';
import { DomainError, SubscriptionService } from '../services/SubscriptionService';
import { WebhookService } from '../services/WebhookService';
import type { Clock } from '../shared/clock';
import { isValidSignature, SIGNATURE_HEADER } from './signature';
import { parseCreateSubscription, parseWebhookEvent } from './validation';

export interface AppDependencies {
  db: Db;
  provider: PaymentProvider;
  clock: Clock;
  webhookSecret: string;
  /** Exposes POST /internal/billing/run (the scheduler tick). Test environments only. */
  enableInternalRoutes?: boolean;
}

/** Public representation of a subscription (the API contract). */
export function toApi(row: SubscriptionRow) {
  return {
    id: row.id,
    customer_id: row.customer_id,
    plan: row.plan,
    status: row.status,
    price: { amount: row.price_amount, currency: row.currency },
    trial_ends_at: row.trial_ends_at,
    current_period_start: row.current_period_start,
    current_period_end: row.current_period_end,
    canceled_at: row.canceled_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
export type SubscriptionResource = ReturnType<typeof toApi>;

const sendError = (res: Response, status: number, code: string, message: string, details?: string[]) =>
  res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });

/** All dependencies are injected: tests pass a fresh DB, a fake clock and a mock provider. */
export function createApp(deps: AppDependencies) {
  const billing = new BillingService(deps.db, deps.provider, deps.clock);
  const subscriptions = new SubscriptionService(deps.db, billing, deps.clock);
  const webhooks = new WebhookService(deps.db, billing, deps.clock);

  const app = express();

  // The webhook route needs the RAW bytes to verify the HMAC, so it is registered
  // before the JSON parser and uses its own raw body parser.
  app.post('/webhooks/payment-provider', express.raw({ type: '*/*' }), (req: Request, res: Response) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!isValidSignature(raw, req.header(SIGNATURE_HEADER), deps.webhookSecret)) {
      return sendError(res, 401, 'invalid_signature', 'Missing or invalid X-Provider-Signature');
    }
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      return sendError(res, 400, 'malformed_payload', 'Body is not valid JSON');
    }
    const parsed = parseWebhookEvent(json);
    if (!parsed.ok) return sendError(res, 400, 'malformed_payload', 'Invalid webhook payload', parsed.errors);

    const outcome = webhooks.handle(parsed.value);
    return res.status(200).json({ event_id: parsed.value.event_id, ...outcome });
  });

  app.use(express.json());

  app.post('/subscriptions', async (req: Request, res: Response) => {
    const parsed = parseCreateSubscription(req.body);
    if (!parsed.ok) return sendError(res, 400, 'validation_error', 'Invalid request body', parsed.errors);
    const created = await subscriptions.create(parsed.value);
    return res.status(201).json(toApi(created));
  });

  app.get('/subscriptions/:id', (req: Request<{ id: string }>, res: Response) => {
    res.status(200).json(toApi(subscriptions.get(req.params.id)));
  });

  app.post('/subscriptions/:id/cancel', (req: Request<{ id: string }>, res: Response) => {
    res.status(200).json(toApi(subscriptions.cancel(req.params.id)));
  });

  if (deps.enableInternalRoutes) {
    app.post('/internal/billing/run', async (_req: Request, res: Response) => {
      res.status(200).json({ processed: await billing.runDue() });
    });
  }

  // Express 5 forwards errors from async handlers here.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (error instanceof DomainError) return sendError(res, error.status, error.code, error.message);
    if (error instanceof SyntaxError) return sendError(res, 400, 'malformed_json', 'Body is not valid JSON');
    return sendError(res, 500, 'internal_error', 'Unexpected error');
  });

  return app;
}
