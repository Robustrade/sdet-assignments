import { describe, it, expect } from 'vitest';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { FakePaymentProvider } from './fake-provider.js';
import { BillingApiClient } from './client.js';
import { SubscriptionBuilder, WebhookBuilder } from './builders.js';

function setup() {
  const store = new Store();
  const provider = new FakePaymentProvider();
  const api = new BillingApiClient(createApp(store, provider));
  return { store, provider, api };
}

async function expectMatchesStore(api: BillingApiClient, store: Store, id: string, status: string) {
  const res = await api.getSubscription(id);
  expect(res.status).toBe(200);
  expect(res.body.status).toBe(status);
  expect(store.getSubscription(id)?.status).toBe(status);
  if (status === 'active') {
    expect(store.invoicesFor(id).some((inv) => inv.status === 'paid')).toBe(true);
  }
}

describe('subscription lifecycle', () => {
  it('trialing -> active when first charge succeeds', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('basic').build());
    const id = created.body.id;

    const hook = new WebhookBuilder()
      .withEventId('evt_trial_ok')
      .withType('payment.succeeded')
      .forSubscription(id)
      .withAmount(1900)
      .buildSigned();

    const res = await api.sendWebhook(hook.rawBody, hook.signature);
    expect(res.status).toBe(200);
    await expectMatchesStore(api, store, id, 'active');
  });

  it('trialing -> past_due -> active -> past_due -> canceled', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('basic').build());
    const id = created.body.id;

    const steps = [
      new WebhookBuilder().withEventId('evt_1').withType('payment.failed').forSubscription(id).forInvoice('inv_a'),
      new WebhookBuilder().withEventId('evt_2').withType('payment.succeeded').forSubscription(id).forInvoice('inv_a'),
      new WebhookBuilder().withEventId('evt_3').withType('payment.failed').forSubscription(id).forInvoice('inv_b'),
      new WebhookBuilder().withEventId('evt_4').withType('payment.failed').forSubscription(id).forInvoice('inv_c').exhausted(),
    ];
    const expected = ['past_due', 'active', 'past_due', 'canceled'];

    for (let i = 0; i < steps.length; i++) {
      const hook = steps[i].buildSigned();
      const res = await api.sendWebhook(hook.rawBody, hook.signature);
      expect(res.status).toBe(200);
      await expectMatchesStore(api, store, id, expected[i]);
    }
  });

  it('active -> canceled via API', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('pro').build());
    const res = await api.cancelSubscription(created.body.id);

    expect(res.status).toBe(200);
    await expectMatchesStore(api, store, created.body.id, 'canceled');
  });

  it('trialing -> canceled via API', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('basic').build());
    const res = await api.cancelSubscription(created.body.id);

    expect(res.status).toBe(200);
    await expectMatchesStore(api, store, created.body.id, 'canceled');
  });

  it('canceled stays canceled even if a late payment.succeeded arrives', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('pro').build());
    const id = created.body.id;

    await api.cancelSubscription(id);
    const hook = new WebhookBuilder()
      .withEventId('evt_stray_ok')
      .withType('payment.succeeded')
      .forSubscription(id)
      .forInvoice('inv_stray')
      .buildSigned();

    await api.sendWebhook(hook.rawBody, hook.signature);
    await expectMatchesStore(api, store, id, 'canceled');
    expect(store.invoicesFor(id).some((inv) => inv.id === 'inv_stray')).toBe(false);
  });
});