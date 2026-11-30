
import request from 'supertest';
import app from '../src/app';
import { createHmac } from 'crypto';

import {
  CustomerBuilder,
  WebhookPayloadBuilder,
} from './builders/testDataBuilders';

const webhookSecret = 'test_webhook_secret';

function createSignature(payload: object): string {
  return createHmac('sha256', webhookSecret)
    .update(JSON.stringify(payload))
    .digest('hex');
}

describe('Payment webhook', () => {
  let subscriptionId: string;

  beforeEach(async () => {
    const customer = new CustomerBuilder().build();

    const response = await request(app)
      .post('/subscriptions')
      .send({
        customerId: customer.id,
        plan: 'basic',
      });

    subscriptionId = response.body.id;
  });

  it('should activate subscription after payment success', async () => {
    const payload = new WebhookPayloadBuilder()
      .withEventType('payment.succeeded')
      .forSubscription(subscriptionId)
      .build();

    const response = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(payload))
      .send(payload);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('active');
  });

  it('should mark subscription past_due after payment failure', async () => {
    const payload = new WebhookPayloadBuilder()
      .withEventType('payment.failed')
      .forSubscription(subscriptionId)
      .build();

    const response = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(payload))
      .send(payload);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('past_due');
  });

  it('should not process the same webhook event twice', async () => {
    const payload = new WebhookPayloadBuilder()
      .withEventId('event_duplicate_1')
      .withEventType('payment.succeeded')
      .forSubscription(subscriptionId)
      .build();

    await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(payload))
      .send(payload);

    const duplicateResponse = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(payload))
      .send(payload);

    expect(duplicateResponse.status).toBe(200);
    expect(duplicateResponse.body.message).toBe('Webhook already processed');
  });

  it('should reject invalid webhook signature', async () => {
    const payload = new WebhookPayloadBuilder()
      .withEventType('payment.succeeded')
      .forSubscription(subscriptionId)
      .build();

    const response = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', 'invalid_signature')
      .send(payload);

    expect(response.status).toBe(401);
  });

  it('should reject webhook without signature', async () => {
    const payload = new WebhookPayloadBuilder()
      .withEventType('payment.succeeded')
      .forSubscription(subscriptionId)
      .build();

    const response = await request(app)
      .post('/webhooks/payment-provider')
      .send(payload);

    expect(response.status).toBe(401);
  });

  it('should not reactivate a canceled subscription', async () => {
    const cancelResponse = await request(app)
      .post(`/subscriptions/${subscriptionId}/cancel`);

    expect(cancelResponse.status).toBe(200);
    expect(cancelResponse.body.status).toBe('canceled');

    const payload = new WebhookPayloadBuilder()
      .withEventType('payment.succeeded')
      .forSubscription(subscriptionId)
      .build();

    const webhookResponse = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(payload))
      .send(payload);

    expect(webhookResponse.status).toBe(200);
    expect(webhookResponse.body.status).toBe('canceled');
  });

  it('should cancel subscription after 3 failed payment attempts', async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const payload = new WebhookPayloadBuilder()
        .withEventId(`event_retry_failure_${attempt}`)
        .withEventType('payment.failed')
        .forSubscription(subscriptionId)
        .build();

      await request(app)
        .post('/webhooks/payment-provider')
        .set('x-webhook-signature', createSignature(payload))
        .send(payload);
    }

    const response = await request(app)
      .get(`/subscriptions/${subscriptionId}`);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('canceled');
    expect(response.body.retryCount).toBe(3);
  });

  it('should reset retry count after successful payment retry', async () => {
    const failurePayload = new WebhookPayloadBuilder()
      .withEventType('payment.failed')
      .forSubscription(subscriptionId)
      .build();

    await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(failurePayload))
      .send(failurePayload);

    const successPayload = new WebhookPayloadBuilder()
      .withEventType('payment.succeeded')
      .forSubscription(subscriptionId)
      .build();

    await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(successPayload))
      .send(successPayload);

    const response = await request(app)
      .get(`/subscriptions/${subscriptionId}`);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('active');
    expect(response.body.retryCount).toBe(0);
  });

  it('should ignore late failure webhook after payment success for the same attempt', async () => {
    const paymentAttemptId = 'payment_attempt_001';

    const successPayload = {
      ...new WebhookPayloadBuilder()
        .withEventId('event_order_success')
        .withEventType('payment.succeeded')
        .forSubscription(subscriptionId)
        .build(),
      payment_attempt_id: paymentAttemptId,
    };

    const successResponse = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(successPayload))
      .send(successPayload);

    expect(successResponse.status).toBe(200);
    expect(successResponse.body.status).toBe('active');

    const failurePayload = {
      ...new WebhookPayloadBuilder()
        .withEventId('event_order_late_failure')
        .withEventType('payment.failed')
        .forSubscription(subscriptionId)
        .build(),
      payment_attempt_id: paymentAttemptId,
    };

    const failureResponse = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', createSignature(failurePayload))
      .send(failurePayload);

    expect(failureResponse.status).toBe(200);
    expect(failureResponse.body.status).toBe('active');
    expect(failureResponse.body.retryCount).toBe(0);
    expect(failureResponse.body.message).toContain('Late failure ignored');
  });
});
