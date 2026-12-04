import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';

import { app } from '../../src/server';
import { db } from '../../src/database/database';

describe('Subscription API Integration Tests', () => {
  beforeEach(() => {
    db.prepare('DELETE FROM audit_events').run();
    db.prepare('DELETE FROM payments').run();
    db.prepare('DELETE FROM invoices').run();
    db.prepare('DELETE FROM webhook_events').run();
    db.prepare('DELETE FROM subscriptions').run();
  });

  it('should create a subscription', async () => {
    const response = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'cus_api_001',
        planId: 'basic'
      });

    expect(response.status).toBe(201);
    expect(response.body.subscriptionId).toBeDefined();
    expect(response.body.status).toBe('trialing');
  });

  it('should retrieve an existing subscription', async () => {
    const created = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'cus_api_002',
        planId: 'basic'
      });

    const response = await request(app)
      .get(`/subscriptions/${created.body.subscriptionId}`);

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(created.body.subscriptionId);
    expect(response.body.status).toBe('trialing');
  });

  it('should return 404 for a nonexistent subscription', async () => {
    const response = await request(app)
      .get('/subscriptions/sub_does_not_exist');

    expect(response.status).toBe(404);
    expect(response.body.error).toBe('Subscription not found');
  });

  it('should cancel a subscription through the API', async () => {
    const created = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'cus_api_003',
        planId: 'basic'
      });

    const subscriptionId = created.body.subscriptionId;

    const response = await request(app)
      .post(`/subscriptions/${subscriptionId}/cancel`);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('canceled');

    const stored = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(subscriptionId) as { status: string } | undefined;

    expect(stored?.status).toBe('canceled');
  });

  it('should reject charging during an active trial', async () => {
    const created = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'cus_api_004',
        planId: 'basic'
      });

    const response = await request(app)
      .post(`/subscriptions/${created.body.subscriptionId}/charge`);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Subscription trial is still active');
  });

  it('should reject charging a canceled subscription', async () => {
    const created = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'cus_api_005',
        planId: 'basic'
      });

    const subscriptionId = created.body.subscriptionId;

    await request(app)
      .post(`/subscriptions/${subscriptionId}/cancel`);

    const response = await request(app)
      .post(`/subscriptions/${subscriptionId}/charge`);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Cannot charge canceled subscription');
  });
  it('should reject an invalid planId', async () => {
  const response = await request(app)
    .post('/subscriptions')
    .send({ customerId: 'cus_api_007', planId: 'invalid' });

  expect(response.status).toBe(400);
});
});