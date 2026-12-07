import express, { type NextFunction, type Request, type Response } from 'express';
import type { SubscriptionService } from './subscription-service';
import type { WebhookProcessor } from '../webhooks/webhook-processor';

type AsyncHandler = (req: Request, res: Response) => Promise<void> | void;
const handle = (fn: AsyncHandler) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

/** HTTP adapter only: parses transport concerns and delegates. All dependencies are injected. */
export function createApp(deps: { subscriptions: SubscriptionService; webhooks: WebhookProcessor }) {
  const app = express();

  // The webhook route needs the exact raw bytes for HMAC verification, so it is mounted before
  // (and instead of) the JSON parser.
  app.post(
    '/webhooks/payment-provider',
    express.raw({ type: () => true, limit: '64kb' }),
    handle((req, res) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const result = deps.webhooks.handle(raw, req.header('X-Provider-Signature'));
      res.status(result.httpStatus).json(result.body);
    }),
  );

  app.use(express.json());

  app.post(
    '/subscriptions',
    handle(async (req, res) => {
      const result = await deps.subscriptions.create(req.body);
      res.status(result.status).json(result.body);
    }),
  );

  app.get(
    '/subscriptions/:id',
    handle((req, res) => {
      const result = deps.subscriptions.get(req.params.id ?? '');
      res.status(result.status).json(result.body);
    }),
  );

  app.post(
    '/subscriptions/:id/cancel',
    handle((req, res) => {
      const result = deps.subscriptions.cancel(req.params.id ?? '');
      res.status(result.status).json(result.body);
    }),
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: 'malformed_json' });
      return;
    }
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}
