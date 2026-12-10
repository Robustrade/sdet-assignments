import { Express } from 'express';
import request from 'supertest';
import { CreateSubscriptionInput, WebhookPayload } from '../../src/service/billingService';

export class BillingApiClient {
  constructor(private readonly app: Express) {}

  createSubscription(payload: CreateSubscriptionInput) {
    return request(this.app).post('/subscriptions').send(payload);
  }

  getSubscription(id: string) {
    return request(this.app).get(`/subscriptions/${id}`);
  }

  cancelSubscription(id: string) {
    return request(this.app).post(`/subscriptions/${id}/cancel`).send();
  }

  sendWebhook(payload: WebhookPayload | Record<string, unknown>, signature?: string) {
    const rawBody = JSON.stringify(payload);
    const req = request(this.app)
      .post('/webhooks/payment-provider')
      .set('Content-Type', 'application/json');

    if (signature !== undefined) {
      req.set('X-Provider-Signature', signature);
    }

    return req.send(rawBody);
  }
}