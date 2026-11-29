
import request from 'supertest';
import { createHmac } from 'crypto';
import { createApp } from '../src/app';
import { MockPaymentProvider } from '../src/providers/paymentProvider';

describe('Payment Flow Integration', () => {
  let provider: MockPaymentProvider;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    provider = new MockPaymentProvider();
    app = createApp(provider);
  });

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

    expect(provider.getCallCount()).toBe(1);

    expect(provider.getLastCall()).toEqual({
      amount: 99900,
      customerId: 'customer_payment_test',
      paymentMethodId: 'pm_test_default',
      idempotencyKey: expect.any(String),
    });
  });

  test('should return 404 for payment on unknown subscription', async () => {
    const response = await request(app)
      .post('/subscriptions/unknown_subscription/payments')
      .send();

    expect(response.status).toBe(404);
    expect(provider.getCallCount()).toBe(0);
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
    expect(provider.getCallCount()).toBe(0);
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

    expect(provider.getCallCount()).toBe(1);
  });

  test('should pass supplied payment details to provider', async () => {
    const subscriptionResponse = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'customer_details_test',
        plan: 'basic',
      });

    const subscriptionId = subscriptionResponse.body.id;

    const response = await request(app)
      .post(`/subscriptions/${subscriptionId}/payments`)
      .set('idempotency-key', 'integration_idem_001')
      .send({
        paymentMethodId: 'pm_integration_001',
      });

    expect(response.status).toBe(200);

    expect(provider.getLastCall()).toEqual({
      amount: 99900,
      customerId: 'customer_details_test',
      paymentMethodId: 'pm_integration_001',
      idempotencyKey: 'integration_idem_001',
    });
  });

  test('should not process duplicate payment with the same idempotency key', async () => {
    const subscriptionResponse = await request(app)
      .post('/subscriptions')
      .send({
        customerId: 'customer_idempotency_test',
        plan: 'basic',
      });

    const subscriptionId = subscriptionResponse.body.id;

    const firstResponse = await request(app)
      .post(`/subscriptions/${subscriptionId}/payments`)
      .set('idempotency-key', 'duplicate_payment_001')
      .send();

    const secondResponse = await request(app)
      .post(`/subscriptions/${subscriptionId}/payments`)
      .set('idempotency-key', 'duplicate_payment_001')
      .send();

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);

    expect(secondResponse.body.idempotentReplay).toBe(true);

    expect(secondResponse.body.invoice.id).toBe(
      firstResponse.body.invoice.id
    );

    expect(secondResponse.body.payment.id).toBe(
      firstResponse.body.payment.id
    );

    expect(provider.getCallCount()).toBe(1);
  });
});
