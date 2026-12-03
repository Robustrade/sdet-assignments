import { WEBHOOK_TYPES, type PaymentWebhookEvent } from '../service/WebhookProcessor';

export type ParseResult = { ok: true; event: PaymentWebhookEvent } | { ok: false; issues: string[] };

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export function parseWebhookPayload(body: unknown): ParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, issues: ['body must be a JSON object'] };
  }
  const b = body as Record<string, unknown>;
  const issues: string[] = [];

  for (const field of ['event_id', 'subscription_id', 'invoice_id', 'currency']) {
    if (!isNonEmptyString(b[field])) issues.push(`${field} is required`);
  }
  if (!WEBHOOK_TYPES.includes(b.type as never)) issues.push(`type must be one of ${WEBHOOK_TYPES.join(', ')}`);
  if (!Number.isInteger(b.amount) || (b.amount as number) <= 0) issues.push('amount must be a positive integer');
  if (b.provider_charge_id !== undefined && !isNonEmptyString(b.provider_charge_id)) {
    issues.push('provider_charge_id must be a string');
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, event: b as unknown as PaymentWebhookEvent };
}
