import request from 'supertest';
import type { Express } from 'express';
import type { CreateSubscriptionRequest } from './builders';
import type { SimulatedWebhook } from './WebhookSimulator';

/** Typed API client: keeps HTTP/transport details out of test logic. */
export class ApiClient {
  constructor(private readonly app: Express) {}

  createSubscription(body: CreateSubscriptionRequest) {
    return request(this.app).post('/subscriptions').send(body);
  }

  /** Sends an arbitrary raw body (e.g. malformed JSON) to the create endpoint. */
  createSubscriptionRaw(rawBody: string) {
    return request(this.app).post('/subscriptions').set('Content-Type', 'application/json').send(rawBody);
  }

  getSubscription(id: string) {
    return request(this.app).get(`/subscriptions/${id}`);
  }

  cancelSubscription(id: string) {
    return request(this.app).post(`/subscriptions/${id}/cancel`);
  }

  changePlan(id: string, body: { plan?: string }) {
    return request(this.app).post(`/subscriptions/${id}/change-plan`).send(body);
  }

  /** Posts the exact raw body + headers produced by WebhookSimulator. */
  deliverWebhook(webhook: SimulatedWebhook) {
    return request(this.app).post('/webhooks/payment-provider').set(webhook.headers).send(webhook.rawBody);
  }
}
