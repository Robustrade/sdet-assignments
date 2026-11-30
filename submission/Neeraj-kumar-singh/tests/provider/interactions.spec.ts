import { describe, it } from 'vitest';
import { chargeDeclined, chargeTimeout } from '../../src/payments/fake-payment-provider.js';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

describe('mocked payment provider', () => {
  it('rolls back an immediate create when the provider throws', async () => {
    const fx = fixture();
    fx.provider.enqueueError(new Error('provider unavailable'));

    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('pro').build()),
      502,
      'provider_error',
    );
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectProviderCalls(1);
    fx.assertions.expectAuditCount(0);
  });

  it('does not call the provider for a rejected create or a replayed webhook', async () => {
    const fx = fixture();
    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('nope').build()),
      400,
      'unknown_plan',
    );

    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('basic').build()),
      201,
    );
    const raw = new WebhookPayloadBuilder()
      .withEventId('evt_replay')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_replay')
      .toRaw();
    await fx.client.postWebhook(raw);
    await fx.client.postWebhook(raw);

    fx.assertions.expectProviderCalls(0);
  });

  it('calls the provider once per billing attempt and records the idempotency key', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('basic').build()),
      201,
    );
    fx.provider.enqueue(chargeDeclined('insufficient_funds'));
    await fx.client.bill(created.id);
    await fx.client.bill(created.id);

    fx.assertions.expectProviderCalls(2);
    fx.assertions.expectCharge(0, {
      amountCents: 1900,
      customerId: 'cust_001',
      paymentMethodId: 'pm_test_visa_4242',
      subscriptionId: created.id,
      idempotencyKey: `bill_${created.id}_1`,
    });
    fx.assertions.expectCharge(1, {
      amountCents: 1900,
      idempotencyKey: `bill_${created.id}_2`,
    });
  });

  it('leaves state unchanged when a trial-end charge times out', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    fx.provider.enqueue(chargeTimeout());

    fx.assertions.expectError(await fx.client.bill(created.id), 504, 'provider_timeout');
    fx.assertions.expectStoredStatus(created.id, 'trialing', 0);
    fx.assertions.expectInvoices(created.id, []);
    fx.assertions.expectProviderCalls(1);
    fx.assertions.expectNotificationCount(0);
  });

  it('rolls back an immediate charge that times out', async () => {
    const fx = fixture();
    fx.provider.enqueue(chargeTimeout());

    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('pro').build()),
      504,
      'provider_timeout',
    );
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectWebhookCount(0);
    fx.assertions.expectAuditCount(0);
    fx.assertions.expectProviderCalls(1);
    fx.assertions.expectCharge(0, { amountCents: 4900, customerId: 'cust_001' });
  });

  it('does not call the provider when billing a canceled subscription', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    await fx.client.cancel(created.id);

    fx.assertions.expectError(await fx.client.bill(created.id), 409, 'invalid_transition');
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectStoredStatus(created.id, 'canceled');
  });
});
