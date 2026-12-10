import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { FakePaymentProvider } from './fake-provider.js';

describe('creating subscriptions', () => {
  it('basic starts in trialing and does not charge yet', async () => {
    const store = new Store();
    const provider = new FakePaymentProvider();
    const app = createApp(store, provider);

    const res = await request(app).post('/subscriptions').send({
      customer_id: 'cust_01',
      plan: 'basic',
      payment_method_id: 'pm_visa',
    });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('trialing');
    expect(provider.calls).toHaveLength(0);
    expect(store.subscriptions.get(res.body.id)?.status).toBe('trialing');
  });

  it('pro charges 4900 USD right away and starts active', async () => {
    const store = new Store();
    const provider = new FakePaymentProvider();
    const app = createApp(store, provider);

    const res = await request(app).post('/subscriptions').send({
      customer_id: 'cust_02',
      plan: 'pro',
      payment_method_id: 'pm_visa',
    });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('active');
    expect(provider.calls).toEqual([
      expect.objectContaining({
        customerId: 'cust_02',
        paymentMethodId: 'pm_visa',
        amount: 4900,
        currency: 'USD',
      }),
    ]);
    expect(store.invoicesFor(res.body.id)).toHaveLength(1);
  });
});