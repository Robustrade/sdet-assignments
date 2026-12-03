import type { Express } from 'express';
import request from 'supertest';

export interface ApiError {
  code: string;
  message: string;
  details?: any;
}

/** Body is either the success payload or an error envelope, depending on status. */
export interface ApiResponse<T = any> {
  status: number;
  body: T & { error: ApiError }; // `error` is only present on non-2xx responses
}

export interface SubscriptionDto {
  id: string;
  customer_id: string;
  plan: string;
  status: string;
  trial_ends_at: string | null;
  next_billing_at: string | null;
  canceled_at: string | null;
  created_at: string;
}

/** Typed wrapper over the HTTP API. Tests never touch supertest directly. */
export class SubscriptionApiClient {
  constructor(private readonly app: Express) {}

  async createSubscription(body: unknown): Promise<ApiResponse<SubscriptionDto>> {
    return this.wrap(request(this.app).post('/subscriptions').send(body as object));
  }

  async postRawSubscription(rawBody: string): Promise<ApiResponse> {
    return this.wrap(request(this.app).post('/subscriptions').set('Content-Type', 'application/json').send(rawBody));
  }

  async getSubscription(id: string): Promise<ApiResponse<SubscriptionDto>> {
    return this.wrap(request(this.app).get(`/subscriptions/${id}`));
  }

  async cancelSubscription(id: string): Promise<ApiResponse<SubscriptionDto>> {
    return this.wrap(request(this.app).post(`/subscriptions/${id}/cancel`));
  }

  async postWebhook(rawBody: string, headers: Record<string, string> = {}): Promise<ApiResponse> {
    return this.wrap(
      request(this.app)
        .post('/webhooks/payment-provider')
        .set({ 'Content-Type': 'application/json', ...headers })
        .send(rawBody),
    );
  }

  private async wrap<T>(req: request.Test): Promise<ApiResponse<T>> {
    const res = await req;
    return { status: res.status, body: res.body };
  }
}
