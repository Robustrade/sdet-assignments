import { describe, expect, it } from 'vitest';
import { chargeDeclined, chargeSucceeded } from '../../src/payments/fake-payment-provider.js';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

async function createPlan(plan: 'basic' | 'pro') {
  const fx = fixture();
  const created = fx.assertions.expectSubscription(
    await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan(plan).build()),
    201,
  );
  return { fx, created };
}

describe('valid lifecycle transitions', () => {
  it('moves trialing to active when the first charge succeeds', async () => {
    const { fx, created } = await createPlan('basic');
    const billed = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);

    expect(billed.status).toBe('active');
    fx.assertions.expectApiMatchesDatabase(billed);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectInvoiceAmount(created.id, 1900);
    fx.assertions.expectProviderCalls(1);
    fx.assertions.expectCharge(0, { amountCents: 1900, idempotencyKey: `bill_${created.id}_1` });
    fx.assertions.expectNoContradictoryRecords();
  });

  it('moves trialing to past_due when the first charge is declined', async () => {
    const { fx, created } = await createPlan('basic');
    fx.provider.enqueue(chargeDeclined());
    const billed = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);

    expect(billed).toMatchObject({ status: 'past_due', failure_count: 1 });
    fx.assertions.expectApiMatchesDatabase(billed);
    fx.assertions.expectInvoices(created.id, ['failed']);
    fx.assertions.expectNoSucceededInvoice(created.id);
    fx.assertions.expectProviderCalls(1);
  });

  it('moves active to past_due when a recurring charge is declined', async () => {
    const { fx, created } = await createPlan('pro');
    fx.provider.enqueue(chargeDeclined());
    const billed = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);

    expect(billed).toMatchObject({ status: 'past_due', failure_count: 1 });
    fx.assertions.expectInvoices(created.id, ['succeeded', 'failed']);
    fx.assertions.expectProviderCalls(2);
    fx.assertions.expectNoContradictoryRecords();
  });

  it('moves past_due back to active when a retry charge succeeds', async () => {
    const { fx, created } = await createPlan('pro');
    fx.provider.enqueue(chargeDeclined()).enqueue(chargeSucceeded('ch_retry'));

    const pastDue = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);
    expect(pastDue.status).toBe('past_due');
    const recovered = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);

    expect(recovered).toMatchObject({ status: 'active', failure_count: 0 });
    fx.assertions.expectApiMatchesDatabase(recovered);
    fx.assertions.expectInvoices(created.id, ['succeeded', 'failed', 'succeeded']);
    fx.assertions.expectProviderCalls(3);
    fx.assertions.expectCharge(2, { amountCents: 4900, idempotencyKey: `bill_${created.id}_3` });
    fx.assertions.expectNoContradictoryRecords();
  });

  it('cancels past_due once payment failures are exhausted', async () => {
    const { fx, created } = await createPlan('pro');
    fx.provider.enqueue(chargeDeclined()).enqueue(chargeDeclined()).enqueue(chargeDeclined());

    const first = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);
    expect(first).toMatchObject({ status: 'past_due', failure_count: 1 });
    const second = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);
    expect(second).toMatchObject({ status: 'past_due', failure_count: 2 });
    const third = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);

    expect(third).toMatchObject({ status: 'canceled', failure_count: 3 });
    fx.assertions.expectApiMatchesDatabase(third);
    fx.assertions.expectInvoices(created.id, ['succeeded', 'failed', 'failed', 'failed']);
    fx.assertions.expectProviderCalls(4);
    fx.assertions.expectNotificationCount(3);
  });

  it('cancels an active subscription through the API', async () => {
    const { fx, created } = await createPlan('pro');
    const canceled = fx.assertions.expectSubscription(await fx.client.cancel(created.id), 200);

    expect(canceled.status).toBe('canceled');
    fx.assertions.expectApiMatchesDatabase(canceled);
    fx.assertions.expectProviderCalls(1);
  });

  it('cancels a trialing subscription through the API', async () => {
    const { fx, created } = await createPlan('basic');
    const canceled = fx.assertions.expectSubscription(await fx.client.cancel(created.id), 200);

    expect(canceled.status).toBe('canceled');
    fx.assertions.expectStoredStatus(created.id, 'canceled');
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectInvoices(created.id, []);
  });

  it('moves trialing to active from a payment.succeeded webhook', async () => {
    const { fx, created } = await createPlan('basic');
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_trial_ok')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_trial_ok')
      .toRaw();

    const response = await fx.client.postWebhook(raw);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ outcome: 'applied', status: 'active' });
    fx.assertions.expectStoredStatus(created.id, 'active', 0);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectWebhook('evt_trial_ok', 1, 'applied');
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectNoContradictoryRecords();
  });

  it('moves active to past_due from a payment.failed webhook', async () => {
    const { fx, created } = await createPlan('pro');
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_renewal_failed')
      .withType('payment.failed')
      .forSubscription(created.id, 4900)
      .withInvoiceId('inv_renewal_failed')
      .toRaw();

    const response = await fx.client.postWebhook(raw);
    expect(response.body).toMatchObject({ outcome: 'applied', status: 'past_due' });
    fx.assertions.expectStoredStatus(created.id, 'past_due', 1);
    fx.assertions.expectInvoices(created.id, ['succeeded', 'failed']);
    fx.assertions.expectProviderCalls(1);
  });

  it('moves trialing to past_due and then canceled after webhook failures exhaust retries', async () => {
    const { fx, created } = await createPlan('basic');

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const raw = new WebhookPayloadBuilder()
        .withEventId(`evt_trial_failure_${attempt}`)
        .withType('payment.failed')
        .forSubscription(created.id, 1900)
        .withInvoiceId(`inv_trial_failure_${attempt}`)
        .toRaw();
      const response = await fx.client.postWebhook(raw);
      const expectedStatus = attempt < 3 ? 'past_due' : 'canceled';
      expect(response.body).toMatchObject({ outcome: 'applied', status: expectedStatus });
      fx.assertions.expectStoredStatus(created.id, expectedStatus, attempt);
    }

    fx.assertions.expectInvoices(created.id, ['failed', 'failed', 'failed']);
    fx.assertions.expectWebhookCount(3);
    fx.assertions.expectNotificationCount(2);
    fx.assertions.expectProviderCalls(0);
  });
});

describe('invalid lifecycle transitions', () => {
  it('does not reactivate a canceled subscription from payment.succeeded', async () => {
    const { fx, created } = await createPlan('basic');
    await fx.client.cancel(created.id);
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_after_cancel')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_after_cancel')
      .toRaw();

    const response = await fx.client.postWebhook(raw);
    expect(response.body).toMatchObject({ outcome: 'ignored', status: 'canceled' });
    fx.assertions.expectStoredStatus(created.id, 'canceled');
    fx.assertions.expectNoSucceededInvoice(created.id);
    fx.assertions.expectWebhook('evt_after_cancel', 1, 'ignored');
    fx.assertions.expectNotificationCount(1);
    fx.assertions.expectProviderCalls(0);
  });

  it('ignores payment.failed for a canceled subscription', async () => {
    const { fx, created } = await createPlan('basic');
    await fx.client.cancel(created.id);
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_failed_after_cancel')
      .withType('payment.failed')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_failed_after_cancel')
      .toRaw();

    const response = await fx.client.postWebhook(raw);

    expect(response.body).toMatchObject({ outcome: 'ignored', status: 'canceled' });
    fx.assertions.expectStoredStatus(created.id, 'canceled', 0);
    fx.assertions.expectNoSucceededInvoice(created.id);
    fx.assertions.expectInvoices(created.id, []);
    fx.assertions.expectWebhook('evt_failed_after_cancel', 1, 'ignored');
    fx.assertions.expectNotificationCount(1);
    fx.assertions.expectProviderCalls(0);
  });

  it('rejects API cancel while the subscription is past_due', async () => {
    const { fx, created } = await createPlan('basic');
    fx.provider.enqueue(chargeDeclined());
    await fx.client.bill(created.id);

    fx.assertions.expectError(await fx.client.cancel(created.id), 409, 'invalid_transition');
    fx.assertions.expectStoredStatus(created.id, 'past_due', 1);
    fx.assertions.expectNotificationCount(1);
  });
});
