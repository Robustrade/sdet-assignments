import request from 'supertest';
import type { Express } from 'express';

/** Typed HTTP seam: tests never touch supertest or URLs directly. */
export class ApiClient {
  constructor(private readonly app: Express) {}

  createSubscription(body: unknown, idempotencyKey?: string) {
    const req = request(this.app).post('/subscriptions');
    if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
    return req.send(body as object);
  }
  reconcile() { return request(this.app).post('/internal/reconcile'); }
  getSubscription(id: string) { return request(this.app).get(`/subscriptions/${id}`); }
  cancel(id: string) { return request(this.app).post(`/subscriptions/${id}/cancel`); }
  runBilling(id: string) { return request(this.app).post(`/internal/subscriptions/${id}/run-billing`); }
  postWebhook(rawBody: string, signature?: string) {
    const req = request(this.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json');
    if (signature !== undefined) req.set('X-Provider-Signature', signature);
    return req.send(rawBody);
  }
}
