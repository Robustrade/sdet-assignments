import request from 'supertest';
import type { Express } from 'express';
import type { CreateSubscriptionRequest } from '../builders/CreateSubscriptionBuilder';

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

export interface ErrorBody {
  error: { code: string; message: string };
}

export interface WebhookAck {
  received: true;
  outcome: 'applied' | 'duplicate' | 'stale' | 'ignored';
}

export interface ApiResponse<T> {
  status: number;
  /** T on success, ErrorBody on failure. Check `status` first. */
  body: T & Partial<ErrorBody>;
}

/** Typed facade over the HTTP API. Supertest stays hidden behind it. */
export class SubscriptionApiClient {
  constructor(private readonly app: Express) {}

  create(body: CreateSubscriptionRequest): Promise<ApiResponse<SubscriptionDto>> {
    return this.wrap(request(this.app).post('/subscriptions').send(body));
  }

  /** Creates and insists on 201; fails with the response body otherwise. */
  async createOk(body: CreateSubscriptionRequest): Promise<SubscriptionDto> {
    const res = await this.create(body);
    if (res.status !== 201) throw new Error(`Expected 201 from POST /subscriptions, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  get(id: string): Promise<ApiResponse<SubscriptionDto>> {
    return this.wrap(request(this.app).get(`/subscriptions/${encodeURIComponent(id)}`));
  }

  cancel(id: string): Promise<ApiResponse<SubscriptionDto>> {
    return this.wrap(request(this.app).post(`/subscriptions/${encodeURIComponent(id)}/cancel`));
  }

  runBilling(): Promise<ApiResponse<{ attempted: number }>> {
    return this.wrap(request(this.app).post('/internal/billing/run'));
  }

  /** Sends the body exactly as given, so signatures over the raw bytes stay meaningful. */
  postWebhook(rawBody: string, headers: Record<string, string> = {}): Promise<ApiResponse<WebhookAck>> {
    return this.wrap(
      request(this.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json').set(headers).send(rawBody),
    );
  }

  private async wrap<T>(req: request.Test): Promise<ApiResponse<T>> {
    const res = await req;
    return { status: res.status, body: res.body };
  }
}
