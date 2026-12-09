import type { IncomingEvent } from '../persistence/WebhookEventRepository';
import type { CreateSubscriptionInput } from '../services/SubscriptionService';
import { WEBHOOK_TYPES, WebhookType } from '../services/WebhookService';

/** Shape checks only (-> 400). Business rules (unknown plan, customer…) are the service's job (-> 422). */

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseCreateSubscription(body: unknown): Parsed<CreateSubscriptionInput> {
  if (!isObject(body)) return { ok: false, errors: ['body must be a JSON object'] };
  const errors = (['customer_id', 'plan', 'payment_method_id'] as const)
    .filter((field) => !isNonEmptyString(body[field]))
    .map((field) => `${field} is required and must be a non-empty string`);
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      customer_id: body.customer_id as string,
      plan: body.plan as string,
      payment_method_id: body.payment_method_id as string,
    },
  };
}

export function parseWebhookEvent(body: unknown): Parsed<IncomingEvent & { type: WebhookType }> {
  if (!isObject(body)) return { ok: false, errors: ['body must be a JSON object'] };
  const errors: string[] = [];
  for (const field of ['event_id', 'subscription_id', 'invoice_id', 'currency'] as const) {
    if (!isNonEmptyString(body[field])) errors.push(`${field} is required and must be a non-empty string`);
  }
  if (!WEBHOOK_TYPES.includes(body.type as WebhookType)) {
    errors.push(`type must be one of ${WEBHOOK_TYPES.join(', ')}`);
  }
  if (!Number.isInteger(body.amount) || (body.amount as number) <= 0) {
    errors.push('amount must be a positive integer (minor units)');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      event_id: body.event_id as string,
      type: body.type as WebhookType,
      subscription_id: body.subscription_id as string,
      invoice_id: body.invoice_id as string,
      amount: body.amount as number,
      currency: body.currency as string,
    },
  };
}
