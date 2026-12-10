import type { Express } from 'express';
import request from 'supertest';

export class BillingApiClient {
  constructor(private readonly app: Express) {}

  createSubscription(payload: Record<string, unknown>) {
    return request(this.app).post('/subscriptions').send(payload);
  }

  getSubscription(id: string) {
    return request(this.app).get(`/subscriptions/${id}`);
  }

  cancelSubscription(id: string) {
    return request(this.app).post(`/subscriptions/${id}/cancel`).send();
  }

  sendWebhook(rawBody: string, signature?: string) {
    const req = request(this.app)
      .post('/webhooks/payment-provider')
      .set('Content-Type', 'application/json');
    if (signature !== undefined) {
      req.set('X-Provider-Signature', signature);
    }
    return req.send(rawBody);
  }
}