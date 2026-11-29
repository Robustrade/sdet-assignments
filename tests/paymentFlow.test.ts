

import request from 'supertest';
import { createHmac } from 'crypto';
import app from '../src/app';

describe('Payment Flow Integration', () => {
  test('should create subscription and process successful payment', async () => {
    const subscriptionResponse = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'customer_payment_test',
        plan: 'basic',
      });

    expect(subscriptionResponse.status).toBe(201);

    const subscriptionId = subscriptionResponse.body.id;

    const paymentResponse = await request(app)
      .post(`/subscriptions/${subscriptionId}/payments`)
      .send();

    expect(paymentResponse.status).toBe(200);
    expect(paymentResponse.body.invoice.status).toBe('paid');
    expect(paymentResponse.body.payment.status).toBe('success');
    expect(paymentResponse.body.subscription.status).toBe('active');
  });

  test('should return 404 for payment on unknown subscription', async () => {
    const response = await request(app)
      .post('/subscriptions/unknown_subscription/payments')
      .send();

    expect(response.status).toBe(404);
  });

  test('should reject payment for canceled subscription', async () => {
    const subscriptionResponse = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'customer_cancel_test',
        plan: 'basic',
      });

    const subscriptionId = subscriptionResponse.body.id;

    await request(app)
      .post(`/subscriptions/${subscriptionId}/cancel`);

    const paymentResponse = await request(app)
      .post(`/subscriptions/${subscriptionId}/payments`)
      .send();

    expect(paymentResponse.status).toBe(400);
  });

  test('should process refund webhook and ignore duplicate event', async () => {
    const subscriptionResponse = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'customer_refund_test',
        plan: 'basic',
      });

    const subscriptionId = subscriptionResponse.body.id;

    await request(app)
      .post(`/subscriptions/${subscriptionId}/payments`)
      .send();

    const payload = {
      event_id: `refund_${Date.now()}`,
      event_type: 'payment.refunded',
      subscription_id: subscriptionId,
    };

    const signature = createHmac(
      'sha256',
      'test_webhook_secret'
    )
      .update(JSON.stringify(payload))
      .digest('hex');

    const firstResponse = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', signature)
      .send(payload);

    expect(firstResponse.status).toBe(200);
    expect(firstResponse.body.message).toBe('Webhook processed');

    const duplicateResponse = await request(app)
      .post('/webhooks/payment-provider')
      .set('x-webhook-signature', signature)
      .send(payload);

    expect(duplicateResponse.status).toBe(200);
    expect(duplicateResponse.body.message).toBe(
      'Webhook already processed'
    );
  });
});
