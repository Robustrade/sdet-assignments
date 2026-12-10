import { describe, it, expect } from 'vitest';
import { createApp, signWebhookBody } from '../src/app.js';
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

describe('webhooks', () => {
  it('rejects bad signature and malformed json', async () => {
    const { api } = setup();
    const hook = new WebhookBuilder().buildSigned('wrong_secret');

    expect((await api.sendWebhook(hook.rawBody, hook.signature)).status).toBe(401);
    expect((await api.sendWebhook(hook.rawBody)).status).toBe(401);

    const badJson = '{not-json';
    expect((await api.sendWebhook(badJson, signWebhookBody(badJson))).status).toBe(400);
  });

  it('processes duplicate event_id once and does not call provider', async () => {
    const { store, provider, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('basic').build());
    const id = created.body.id;

    const hook = new WebhookBuilder()
      .withEventId('evt_dup')
      .withType('payment.succeeded')
      .forSubscription(id)
      .forInvoice('inv_dup')
      .withAmount(1900)
      .buildSigned();

    expect((await api.sendWebhook(hook.rawBody, hook.signature)).status).toBe(200);
    expect((await api.sendWebhook(hook.rawBody, hook.signature)).status).toBe(200);

    expect(provider.calls).toHaveLength(0);
    expect(store.invoicesFor(id)).toHaveLength(1);
    expect(store.auditFor(id).filter((ev) => ev.action === 'payment.succeeded')).toHaveLength(1);
    expect(store.webhookEventsById('evt_dup').map((ev) => ev.duplicate)).toEqual([false, true]);
  });

  it('ignores late payment.failed after invoice was already paid', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('basic').build());
    const id = created.body.id;

    const ok = new WebhookBuilder()
      .withEventId('evt_ok')
      .withType('payment.succeeded')
      .forSubscription(id)
      .forInvoice('inv_same')
      .buildSigned();
    const lateFail = new WebhookBuilder()
      .withEventId('evt_late_fail')
      .withType('payment.failed')
      .forSubscription(id)
      .forInvoice('inv_same')
      .buildSigned();

    await api.sendWebhook(ok.rawBody, ok.signature);
    await api.sendWebhook(lateFail.rawBody, lateFail.signature);

    expect(store.getSubscription(id)?.status).toBe('active');
    expect(store.invoicesFor(id)[0]?.status).toBe('paid');
  });

  it('records payment.refunded without changing subscription status', async () => {
    const { store, api } = setup();
    const created = await api.createSubscription(new SubscriptionBuilder().withPlan('pro').build());
    const id = created.body.id;
    const paidInvoiceId = store.invoicesFor(id)[0].id;

    const refund = new WebhookBuilder()
      .withEventId('evt_refund')
      .withType('payment.refunded')
      .forSubscription(id)
      .forInvoice(paidInvoiceId)
      .buildSigned();

    expect((await api.sendWebhook(refund.rawBody, refund.signature)).status).toBe(200);
    expect(store.getSubscription(id)?.status).toBe('active');
    expect(store.invoicesFor(id)[0]?.status).toBe('refunded');
  });
});