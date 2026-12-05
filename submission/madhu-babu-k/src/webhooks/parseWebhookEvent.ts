import { ServiceError } from '../services/errors';

export const WEBHOOK_TYPES = ['payment.succeeded', 'payment.failed', 'payment.refunded'] as const;

export interface WebhookEvent {
  id: string;
  type: (typeof WEBHOOK_TYPES)[number];
  created_at: string;
  data: { invoice_id: string; charge_id: string; amount: number; failure_reason?: string };
}

const invalid = (message: string) => new ServiceError(400, 'INVALID_WEBHOOK_PAYLOAD', message);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Validates the payload shape from STRATEGY.md 5. Throws a 400 ServiceError. */
export function parseWebhookEvent(rawBody: Buffer): WebhookEvent {
  let body: unknown;
  try {
    body = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw invalid('Body is not valid JSON');
  }
  if (!isObject(body)) throw invalid('Body must be a JSON object');
  if (!isText(body.id)) throw invalid('id is required');
  if (!isText(body.type)) throw invalid('type is required');
  if (!WEBHOOK_TYPES.includes(body.type as WebhookEvent['type'])) {
    throw new ServiceError(400, 'UNKNOWN_EVENT_TYPE', `Unknown event type ${body.type}`);
  }
  if (!isText(body.created_at) || Number.isNaN(Date.parse(body.created_at))) throw invalid('created_at must be a date');

  const data = body.data;
  if (!isObject(data)) throw invalid('data is required');
  if (!isText(data.invoice_id)) throw invalid('data.invoice_id is required');
  if (!isText(data.charge_id)) throw invalid('data.charge_id is required');
  if (!Number.isInteger(data.amount) || (data.amount as number) <= 0) throw invalid('data.amount must be a positive integer');
  if (data.failure_reason !== undefined && typeof data.failure_reason !== 'string') {
    throw invalid('data.failure_reason must be a string');
  }
  return body as unknown as WebhookEvent;
}
