import { describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

describe('end-to-end billing flow', () => {
  it('creates a trial, bills it, and records a refund without leaving the active state', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(
        new SubscriptionRequestBuilder().withCustomer('cust_002').withPaymentMethod('pm_test_mastercard').withPlan('basic').build(),
      ),
      201,
    );
    expect(created.status).toBe('trialing');
    fx.assertions.expectProviderCalls(0);

    const active = fx.assertions.expectSubscription(await fx.client.bill(created.id), 200);
    expect(active).toMatchObject({
      status: 'active',
      customer_id: 'cust_002',
      payment_method_id: 'pm_test_mastercard',
      plan: 'basic',
    });
    fx.assertions.expectApiMatchesDatabase(active);
    fx.assertions.expectCharge(0, {
      customerId: 'cust_002',
      paymentMethodId: 'pm_test_mastercard',
      amountCents: 1900,
      currency: 'USD',
      idempotencyKey: `bill_${created.id}_1`,
    });

    const paid = new WebhookPayloadBuilder()
      .withEventId('evt_refund_me')
      .withType('payment.refunded')
      .forSubscription(created.id, 1900)
      .withInvoiceId('inv_missing_for_refund')
      .toRaw();
    const missingRefund = await fx.client.postWebhook(paid);
    expect(missingRefund.body).toMatchObject({ outcome: 'ignored', status: 'active' });

    const invoiceId = 'inv_cycle_1';
    const succeeded = new WebhookPayloadBuilder()
      .withEventId('evt_cycle_1')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId(invoiceId)
      .toRaw();
    const refund = new WebhookPayloadBuilder()
      .withEventId('evt_cycle_1_refund')
      .withType('payment.refunded')
      .forSubscription(created.id, 1900)
      .withInvoiceId(invoiceId)
      .toRaw();

    await fx.client.postWebhook(succeeded);
    const refunded = await fx.client.postWebhook(refund);

    expect(refunded.body).toMatchObject({ outcome: 'applied', status: 'active' });
    fx.assertions.expectStoredStatus(created.id, 'active');
    fx.assertions.expectRefunded(invoiceId, true);
    fx.assertions.expectProviderCalls(1);
    fx.assertions.expectNoContradictoryRecords();

    const successAgain = new WebhookPayloadBuilder()
      .withEventId('evt_cycle_1_success_again')
      .withType('payment.succeeded')
      .forSubscription(created.id, 1900)
      .withInvoiceId(invoiceId)
      .toRaw();
    await fx.client.postWebhook(successAgain);
    fx.assertions.expectRefunded(invoiceId, true);

    const fetched = fx.assertions.expectSubscription(await fx.client.getSubscription(created.id), 200);
    expect(fetched.status).toBe('active');
    fx.assertions.expectApiMatchesDatabase(fetched);
  });
});
