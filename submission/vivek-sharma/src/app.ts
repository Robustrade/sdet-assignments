import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Db } from './db/connection';
import type { Clock, Notifier, PaymentProvider } from './ports';
import { SubscriptionService, WebhookService } from './services';
import { SubscriptionStore } from './store';

export interface AppDeps {
  db: Db;
  provider: PaymentProvider;
  clock: Clock;
  notifier: Notifier;
  webhookSecret: string;
}

/**
 * PATTERN: Factory + dependency injection. Tests build the app with a mock
 * mock provider / fake clock; nothing in here reaches out to the network.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();
  const store = new SubscriptionStore(deps.db);
  const serviceDeps = { store, provider: deps.provider, clock: deps.clock, notifier: deps.notifier };
  const subscriptions = new SubscriptionService(serviceDeps);
  const webhooks = new WebhookService(serviceDeps, deps.webhookSecret);

  const wrap =
    (fn: (req: Request, res: Response) => Promise<void> | void) => (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve(fn(req, res)).catch(next);
    };

  app.post(
    '/subscriptions',
    express.json(),
    wrap(async (req, res) => {
      const r = await subscriptions.create(req.body);
      res.status(r.status).json(r.body);
    }),
  );
  app.get(
    '/subscriptions/:id',
    wrap((req, res) => {
      const r = subscriptions.get(String(req.params.id));
      res.status(r.status).json(r.body);
    }),
  );
  app.post(
    '/subscriptions/:id/cancel',
    wrap((req, res) => {
      const r = subscriptions.cancel(String(req.params.id));
      res.status(r.status).json(r.body);
    }),
  );
  app.post(
    '/subscriptions/:id/change-plan',
    express.json(),
    wrap((req, res) => {
      const r = subscriptions.changePlan(String(req.params.id), req.body);
      res.status(r.status).json(r.body);
    }),
  );
  // Raw body is required so the HMAC is computed over the exact bytes received.
  app.post(
    '/webhooks/payment-provider',
    express.raw({ type: '*/*' }),
    wrap((req, res) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const r = webhooks.handle(raw, req.header('X-Provider-Signature'));
      res.status(r.status).json(r.body);
    }),
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if ((err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid_json' });
    } else {
      res.status(500).json({ error: 'internal_error' });
    }
  });

  return app;
}
