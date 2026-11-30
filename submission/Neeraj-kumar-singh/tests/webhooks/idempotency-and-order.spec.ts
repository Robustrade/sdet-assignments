import { describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

describe('webhook idempotency and ordering', () => {
  it('rejects a conflicting reuse of an event_id', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const first = new WebhookPayloadBuilder()
      .withEventId('evt_conflict')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_conflict')
      .toRaw();
    const conflicting = new WebhookPayloadBuilder()
      .withEventId('evt_conflict')
      .withType('payment.failed')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_conflict')
      .toRaw();

    await fx.client.postWebhook(first);
    const replay = await fx.client.postWebhook(conflicting);

    expect(replay.status).toBe(409);
    expect(replay.body).toMatchObject({ error: 'conflicting_event_id' });
    fx.assertions.expectStoredStatus(created.id, 'active', 0);
    fx.assertions.expectWebhookCount(1);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
  });

  it('applies the same event_id once and records the redelivery as a no-op', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_once')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_once')
      .toRaw();

    const first = await fx.client.postWebhook(raw);
    const second = await fx.client.postWebhook(raw);

    expect(first.body).toMatchObject({ outcome: 'applied', status: 'active' });
    expect(second.body).toMatchObject({ outcome: 'duplicate', status: 'active' });
    fx.assertions.expectWebhook('evt_once', 2, 'applied');
    fx.assertions.expectWebhookCount(1);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectNotificationCount(1);
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectAuditKind(created.id, 'webhook_duplicate');
    fx.assertions.expectNoContradictoryRecords();
  });

  it('ignores a later payment.failed for an invoice that already succeeded', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const succeeded = new WebhookPayloadBuilder()
      .withEventId('evt_paid')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_shared')
      .toRaw();
    const failedLate = new WebhookPayloadBuilder()
      .withEventId('evt_paid_late_fail')
      .withType('payment.failed')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_shared')
      .toRaw();

    await fx.client.postWebhook(succeeded);
    const stale = await fx.client.postWebhook(failedLate);

    expect(stale.body).toMatchObject({ outcome: 'stale', status: 'active' });
    fx.assertions.expectStoredStatus(created.id, 'active', 0);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectWebhook('evt_paid_late_fail', 1, 'stale');
    fx.assertions.expectNotificationCount(1);
    fx.assertions.expectProviderCalls(0);
  });

  it('lets a later success recover a failed invoice without a second provider charge', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const failed = new WebhookPayloadBuilder()
      .withEventId('evt_fail_first')
      .withType('payment.failed')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_shared')
      .toRaw();
    const succeeded = new WebhookPayloadBuilder()
      .withEventId('evt_success_second')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_shared')
      .toRaw();

    await fx.client.postWebhook(failed);
    const recovered = await fx.client.postWebhook(succeeded);

    expect(recovered.body).toMatchObject({ outcome: 'applied', status: 'active' });
    fx.assertions.expectStoredStatus(created.id, 'active', 0);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectWebhookCount(2);
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectNoContradictoryRecords();
  });
});
