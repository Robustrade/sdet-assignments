import { describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder } from '../support/builders.js';
import { bindFixture } from '../support/fixture.js';

const fixture = bindFixture();

describe('subscription API contract', () => {
  it('creates a basic subscription in trialing and does not charge', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('basic').build()),
      201,
    );

    expect(created).toMatchObject({
      customer_id: 'cust_001',
      plan: 'basic',
      payment_method_id: 'pm_test_visa_4242',
      status: 'trialing',
      failure_count: 0,
    });
    fx.assertions.expectApiMatchesDatabase(created);
    fx.assertions.expectInvoices(created.id, []);
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectNotificationCount(0);

    const fetched = fx.assertions.expectSubscription(await fx.client.getSubscription(created.id), 200);
    expect(fetched).toEqual(created);
  });

  it('charges immediately for pro and returns active when the provider succeeds', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('pro').build()),
      201,
    );

    expect(created.status).toBe('active');
    fx.assertions.expectApiMatchesDatabase(created);
    fx.assertions.expectInvoices(created.id, ['succeeded']);
    fx.assertions.expectInvoiceAmount(created.id, 4900);
    fx.assertions.expectProviderCalls(1);
    fx.assertions.expectCharge(0, {
      customerId: 'cust_001',
      paymentMethodId: 'pm_test_visa_4242',
      amountCents: 4900,
      currency: 'USD',
      subscriptionId: created.id,
      idempotencyKey: `create_${created.id}`,
    });
    fx.assertions.expectNotificationCount(1);
    fx.assertions.expectNoContradictoryRecords();
  });

  it('returns 404 for an unknown subscription', async () => {
    const fx = fixture();
    fx.assertions.expectError(await fx.client.getSubscription('sub_missing'), 404, 'unknown_subscription');
    fx.assertions.expectError(await fx.client.cancel('sub_missing'), 404, 'unknown_subscription');
  });
});

describe('validation failures leave no persisted subscription or provider call', () => {
  it('rejects an unknown plan', async () => {
    const fx = fixture();
    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPlan('enterprise').build()),
      400,
      'unknown_plan',
    );
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectAuditCount(0);
  });

  it('rejects a missing customer id', async () => {
    const fx = fixture();
    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().omit('customer_id').build()),
      400,
      'validation_error',
    );
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectProviderCalls(0);
  });

  it('rejects an unknown customer', async () => {
    const fx = fixture();
    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withCustomer('cust_missing').build()),
      400,
      'unknown_customer',
    );
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectProviderCalls(0);
  });

  it('rejects a payment method that is not attached to the customer', async () => {
    const fx = fixture();
    fx.assertions.expectError(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().withPaymentMethod('pm_stolen').build()),
      400,
      'invalid_payment_method',
    );
    fx.assertions.expectSubscriptionCount(0);
    fx.assertions.expectProviderCalls(0);
  });

  it('rejects a second cancel and does not charge or notify again', async () => {
    const fx = fixture();
    const created = fx.assertions.expectSubscription(
      await fx.client.createSubscription(new SubscriptionRequestBuilder().build()),
      201,
    );
    const canceled = fx.assertions.expectSubscription(await fx.client.cancel(created.id), 200);
    expect(canceled.status).toBe('canceled');

    fx.assertions.expectError(await fx.client.cancel(created.id), 409, 'already_canceled');
    fx.assertions.expectStoredStatus(created.id, 'canceled', 0);
    fx.assertions.expectProviderCalls(0);
    fx.assertions.expectNotificationCount(1);
    fx.assertions.expectInvoices(created.id, []);
    fx.assertions.expectAuditTrail(created.id, [
      { kind: 'created', fromStatus: null, toStatus: 'trialing', detail: 'plan:basic' },
      { kind: 'transition', fromStatus: 'trialing', toStatus: 'canceled', detail: 'cancel:api_cancel' },
    ]);
  });
});
