import type { Express } from 'express';
import request from 'supertest';
import type { SubscriptionResource } from '../../src/http/app';

export interface ErrorBody {
  error: { code: string; message: string; details?: string[] };
}

export interface ApiResponse<T> {
  status: number;
  body: T;
}

/**
 * Typed HTTP client. Tests talk to the service only through this class, so
 * transport details (Supertest, headers, paths) live in one place.
 */
export class ApiClient {
  constructor(private readonly app: Express) {}

  async createSubscription(body: unknown): Promise<ApiResponse<SubscriptionResource & ErrorBody>> {
    return this.send(request(this.app).post('/subscriptions').send(body as object));
  }

  /** Sends a body as-is, e.g. broken JSON. */
  async createSubscriptionRaw(rawBody: string): Promise<ApiResponse<ErrorBody>> {
    return this.send(request(this.app).post('/subscriptions').set('Content-Type', 'application/json').send(rawBody));
  }

  async getSubscription(id: string): Promise<ApiResponse<SubscriptionResource & ErrorBody>> {
    return this.send(request(this.app).get(`/subscriptions/${encodeURIComponent(id)}`));
  }

  async cancelSubscription(id: string): Promise<ApiResponse<SubscriptionResource & ErrorBody>> {
    return this.send(request(this.app).post(`/subscriptions/${encodeURIComponent(id)}/cancel`));
  }

  /** The scheduler tick (test-only internal route). */
  async runBilling(): Promise<ApiResponse<{ processed: number }>> {
    return this.send(request(this.app).post('/internal/billing/run'));
  }

  private async send<T>(req: request.Test): Promise<ApiResponse<T>> {
    const res = await req;
    return { status: res.status, body: res.body as T };
  }
}
