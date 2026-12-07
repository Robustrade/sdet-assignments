import request from 'supertest';
import type { Express } from 'express';
import { z } from 'zod';

/**
 * Typed HTTP client. Specs never touch Supertest or URLs directly. Every successful response
 * is parsed against its contract schema, so payload shape is verified on every call, not
 * only in "contract" tests.
 */
const InvoiceSummarySchema = z
  .object({
    id: z.string(),
    status: z.enum(['pending', 'failed', 'paid', 'void', 'refunded']),
    amount: z.number().int().positive(),
    currency: z.string().length(3),
  })
  .strict();

export const SubscriptionViewSchema = z
  .object({
    id: z.string().regex(/^sub_/),
    customer_id: z.string(),
    plan: z.enum(['basic', 'pro']),
    status: z.enum(['trialing', 'active', 'past_due', 'canceled']),
    payment_method_id: z.string(),
    trial_end: z.string().datetime(),
    current_period_start: z.string().datetime(),
    current_period_end: z.string().datetime(),
    canceled_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    latest_invoice: InvoiceSummarySchema.nullable(),
  })
  .strict();
export type SubscriptionView = z.infer<typeof SubscriptionViewSchema>;

export const ErrorBodySchema = z.object({ error: z.string() }).passthrough();
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const WebhookAckSchema = z
  .object({ status: z.enum(['processed', 'duplicate', 'ignored']), reason: z.string().optional() })
  .strict();
export type WebhookAck = z.infer<typeof WebhookAckSchema>;

export interface ApiResponse<T> {
  status: number;
  body: T;
}

export class SubscriptionApiClient {
  constructor(private readonly app: Express) {}

  async createSubscription(body: unknown): Promise<ApiResponse<SubscriptionView | ErrorBody>> {
    const res = await request(this.app).post('/subscriptions').send(body as object);
    return this.parse(res, 201, SubscriptionViewSchema);
  }

  /** Raw JSON string body, for malformed-JSON tests. */
  async createSubscriptionRaw(raw: string): Promise<ApiResponse<ErrorBody>> {
    const res = await request(this.app).post('/subscriptions').set('Content-Type', 'application/json').send(raw);
    return { status: res.status, body: ErrorBodySchema.parse(res.body) };
  }

  async getSubscription(id: string): Promise<ApiResponse<SubscriptionView | ErrorBody>> {
    const res = await request(this.app).get(`/subscriptions/${id}`);
    return this.parse(res, 200, SubscriptionViewSchema);
  }

  async cancel(id: string): Promise<ApiResponse<SubscriptionView | ErrorBody>> {
    const res = await request(this.app).post(`/subscriptions/${id}/cancel`);
    return this.parse(res, 200, SubscriptionViewSchema);
  }

  async postWebhook(rawBody: string, signature?: string): Promise<ApiResponse<WebhookAck | ErrorBody>> {
    let req = request(this.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json');
    if (signature !== undefined) req = req.set('X-Provider-Signature', signature);
    const res = await req.send(rawBody);
    return this.parse(res, 200, WebhookAckSchema);
  }

  // Convenience wrappers for steps that are expected to succeed: they fail loudly otherwise.
  async createOk(body: unknown): Promise<SubscriptionView> {
    return expectStatus(await this.createSubscription(body), 201) as SubscriptionView;
  }

  async getOk(id: string): Promise<SubscriptionView> {
    return expectStatus(await this.getSubscription(id), 200) as SubscriptionView;
  }

  async cancelOk(id: string): Promise<SubscriptionView> {
    return expectStatus(await this.cancel(id), 200) as SubscriptionView;
  }

  private parse<T>(res: request.Response, successStatus: number, schema: z.ZodType<T>): ApiResponse<T | ErrorBody> {
    if (res.status === successStatus) {
      const parsed = schema.safeParse(res.body);
      if (!parsed.success) {
        throw new Error(`Response contract violated (${res.status}): ${parsed.error.message}\n${JSON.stringify(res.body)}`);
      }
      return { status: res.status, body: parsed.data };
    }
    return { status: res.status, body: ErrorBodySchema.parse(res.body) };
  }
}

function expectStatus<T>(res: ApiResponse<T>, status: number): T {
  if (res.status !== status) {
    throw new Error(`Expected HTTP ${status} but got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}
