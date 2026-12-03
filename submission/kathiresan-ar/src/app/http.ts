import express, { type NextFunction, type Request, type Response } from 'express';
import { DomainError, type ErrorCode } from '../domain/errors';
import type { Subscription } from '../domain/types';
import type { SubscriptionService } from '../service/SubscriptionService';
import type { WebhookProcessor } from '../service/WebhookProcessor';
import { SIGNATURE_HEADER, verifySignature } from './signature';
import { parseWebhookPayload } from './webhookPayload';

const STATUS_FOR: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNKNOWN_PLAN: 400,
  UNKNOWN_CUSTOMER: 422,
  INVALID_PAYMENT_METHOD: 422,
  NOT_FOUND: 404,
  INVALID_TRANSITION: 409,
  PAYMENT_DECLINED: 402,
  PROVIDER_TIMEOUT: 504,
};

const toDto = (s: Subscription) => ({
  id: s.id,
  customer_id: s.customerId,
  plan: s.plan,
  status: s.status,
  trial_ends_at: s.trialEndsAt,
  next_billing_at: s.nextBillingAt,
  canceled_at: s.canceledAt,
  created_at: s.createdAt,
});

const sendError = (res: Response, status: number, code: string, message: string, details?: unknown) =>
  res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });

export function createHttpApp(deps: { service: SubscriptionService; webhooks: WebhookProcessor; webhookSecret: string }) {
  const app = express();

  // raw body is needed so the signature is checked over the exact bytes we received
  app.post('/webhooks/payment-provider', express.raw({ type: '*/*' }), (req, res) => {
    const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(raw, req.header(SIGNATURE_HEADER), deps.webhookSecret)) {
      return sendError(res, 401, 'INVALID_SIGNATURE', 'signature missing or invalid');
    }

    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      return sendError(res, 400, 'MALFORMED_PAYLOAD', 'body is not valid JSON');
    }

    const parsed = parseWebhookPayload(json);
    if (!parsed.ok) return sendError(res, 400, 'VALIDATION_ERROR', 'invalid webhook payload', { issues: parsed.issues });

    return res.status(200).json(deps.webhooks.process(parsed.event));
  });

  app.use(express.json());

  app.post('/subscriptions', async (req, res, next) => {
    try {
      res.status(201).json(toDto(await deps.service.create(req.body ?? {})));
    } catch (err) {
      next(err);
    }
  });

  app.get('/subscriptions/:id', (req, res, next) => {
    try {
      res.json(toDto(deps.service.get(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  app.post('/subscriptions/:id/cancel', (req, res, next) => {
    try {
      res.json(toDto(deps.service.cancel(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) return sendError(res, STATUS_FOR[err.code], err.code, err.message, err.details);
    if (err?.type === 'entity.parse.failed') return sendError(res, 400, 'MALFORMED_PAYLOAD', 'body is not valid JSON');
    return sendError(res, 500, 'INTERNAL_ERROR', 'unexpected error');
  });

  return app;
}
