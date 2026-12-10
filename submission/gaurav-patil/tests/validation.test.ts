import { describe, it, expect } from 'vitest';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { FakePaymentProvider } from './fake-provider.js';
import { BillingApiClient } from './client.js';
import { SubscriptionBuilder } from './builders.js';

function setup() {
  const store = new Store();
  const provider = new FakePaymentProvider();
  const api = new BillingApiClient(createApp(store, provider));
  return { store, provider, api };
}

describe('validation and provider failures', () => {
  it('rejects bad plan or missing customer without charging or saving', async () => {
    const { store, provider, api } = setup();

    const badPlan = await api.createSubscription(new SubscriptionBuilder().withPlan('enterprise').build());
    const missingCustomer = await api.createSubscription(new SubscriptionBuilder().forCustomer('').build());

    expect(badPlan.status).toBe(400);
    expect(missingCustomer.status).toBe(400);
    expect(provider.calls).toHaveLength(0);
    expect(store.subscriptions.size).toBe(0);
  });

  it('rejects canceling twice', async () => {
    const { api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('pro').build());

    expect((await api.cancelSubscription(created.body.id)).status).toBe(200);
    expect((await api.cancelSubscription(created.body.id)).status).toBe(409);
  });

  it('moves pro to past_due on provider decline with failed invoice', async () => {
    const { store, provider, api } = setup();
    provider.nextOutcome = { kind: 'declined', reason: 'insufficient_funds' };

    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('pro').build());
    expect(created.body.status).toBe('past_due');
    expect(store.getSubscription(created.body.id)?.status).toBe('past_due');
    expect(store.invoicesFor(created.body.id)[0]?.status).toBe('failed');
  });

  it('moves pro to past_due on provider timeout with pending invoice', async () => {
    const { store, provider, api } = setup();
    provider.nextOutcome = { kind: 'timeout' };

    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('pro').build());
    expect(created.body.status).toBe('past_due');
    expect(store.invoicesFor(created.body.id)[0]?.status).toBe('pending');
  });
});