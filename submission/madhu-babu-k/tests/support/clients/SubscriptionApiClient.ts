import request from 'supertest';
import type { Express } from 'express';

/** The API contract as the tests expect it (STRATEGY.md 5), defined independently of the service. */
export interface InvoiceDto {
  id: string;
  amount: number;
  currency: string;
  status: 'pending' | 'paid' | 'failed' | 'refunded';
}

export interface SubscriptionDto {
  id: string;
  customerId: string;
  planId: string;
  status: 'trialing' | 'active' | 'past_due' | 'canceled';
  trialEndsAt: string | null;
  canceledAt: string | null;
  latestInvoice: InvoiceDto | null;
}

export interface WebhookAck {
  received: true;
  outcome: 'applied' | 'duplicate' | 'stale' | 'ignored';
}

/** On an error status, `body` holds `{ error: { code, message } }` instead. */
export interface ApiResponse<T> {
  status: number;
  body: T;
}

/** Typed facade over the HTTP API. Supertest stays hidden behind it. */
export class SubscriptionApiClient {
  constructor(private readonly app: Express) {}

  async create(body: object): Promise<ApiResponse<SubscriptionDto>> {
    const res = await request(this.app).post('/subscriptions').send(body);
    return { status: res.status, body: res.body };
  }

  /** Creates and insists on 201; fails with the response body otherwise. */
  async createOk(body: object): Promise<SubscriptionDto> {
    const res = await this.create(body);
    if (res.status !== 201) throw new Error(`Expected 201 from POST /subscriptions, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  async get(id: string): Promise<ApiResponse<SubscriptionDto>> {
    const res = await request(this.app).get(`/subscriptions/${encodeURIComponent(id)}`);
    return { status: res.status, body: res.body };
  }

  /** Sends the body exactly as given, so a signature over the raw bytes stays meaningful. */
  async postWebhook(rawBody: string, headers: Record<string, string> = {}): Promise<ApiResponse<WebhookAck>> {
    const res = await request(this.app)
      .post('/webhooks/payment-provider')
      .set('Content-Type', 'application/json')
      .set(headers)
      .send(rawBody);
    return { status: res.status, body: res.body };
  }

  async runBilling(): Promise<ApiResponse<{ attempted: number }>> {
    const res = await request(this.app).post('/internal/billing/run');
    return { status: res.status, body: res.body };
  }

  async cancel(id: string): Promise<ApiResponse<SubscriptionDto>> {
    const res = await request(this.app).post(`/subscriptions/${encodeURIComponent(id)}/cancel`);
    return { status: res.status, body: res.body };
  }
}
