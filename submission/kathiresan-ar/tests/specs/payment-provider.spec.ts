import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aCustomer, aPaymentSucceededEvent, aSubscriptionRequest } from '../support/builders';
import { TestEnvironment } from '../support/TestEnvironment';

let env: TestEnvironment;
beforeEach(() => (env = TestEnvironment.create()));
afterEach(() => env.close());

describe('what is sent to the provider', () => {
  it('upfront charge: called once with customer, payment method, plan price and an invoice-based idempotency key', async () => {
    const customer = env.seedCustomer(aCustomer().withPaymentMethod('pm_test_visa_4242'));

    const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('basic').build());

    expect(env.provider.callCount).toBe(1);
    const [invoice] = env.repos.invoices.listForSubscription(res.body.id);
    expect(env.provider.lastCall()).toEqual({
      customerId: customer.id,
      paymentMethodId: 'pm_test_visa_4242',
      amount: 1900,
      currency: 'USD',
      idempotencyKey: invoice.id,
    });
  });

  it('each retry is a new attempt with its own idempotency key', async () => {
    const { subscription } = await env.given.pastDueSubscription();
    env.provider.willDecline().willSucceed();

    await env.runBilling(subscription.id);
    await env.runBilling(subscription.id);

    const keys = env.provider.calls.map((c) => c.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    const invoiceIds = env.repos.invoices.listForSubscription(subscription.id).slice(1).map((i) => i.id);
    expect(keys).toEqual(invoiceIds);
  });
});

describe('when the provider must NOT be called', () => {
  it('pro subscription creation (trial) does not charge', async () => {
    const customer = env.seedCustomer(aCustomer());
    await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('pro').build());
    env.verify.providerNotCalled();
  });

  it('rejected creation does not charge', async () => {
    await env.api.createSubscription(aSubscriptionRequest().withCustomerId('cust_ghost').withPaymentMethod('pm_1').onPlan('basic').build());
    env.verify.providerNotCalled();
  });

  it('webhooks (first delivery or replay) never trigger a charge', async () => {
    const { invoice } = await env.given.subscriptionAwaitingWebhook();
    const event = aPaymentSucceededEvent().forInvoice(invoice).build();

    await env.webhooks.deliver(event);
    await env.webhooks.deliver(event);

    env.verify.providerNotCalled();
  });

  it('billing run while a timed-out charge is unresolved does not charge again', async () => {
    const { subscription } = await env.given.subscriptionAwaitingWebhook();

    const run = await env.runBilling(subscription.id);

    expect(run).toEqual({ kind: 'skipped', reason: 'awaiting_provider' });
    env.verify.providerNotCalled();
  });

  it('a second billing run in the same period does not charge again', async () => {
    const { subscription } = await env.given.activeSubscription();
    const run = await env.runBilling(subscription.id);
    expect(run).toEqual({ kind: 'skipped', reason: 'not_due' });
    env.verify.providerNotCalled();
  });
});

describe('behaviour per provider outcome', () => {
  it('success → invoice paid with the provider charge id', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.endTrial();

    await env.runBilling(subscription.id);

    const [invoice] = env.repos.invoices.listForSubscription(subscription.id);
    expect(invoice).toMatchObject({ status: 'paid', providerChargeId: 'ch_fake_1', attempt: 1 });
  });

  it('decline → past_due, failed invoice, no paid invoice', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.endTrial();
    env.provider.willDecline('insufficient_funds');

    const run = await env.runBilling(subscription.id);

    expect(run).toMatchObject({ kind: 'charged', outcome: 'declined' });
    await env.verify.subscriptionIs(subscription.id, 'past_due');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['failed']);
    expect(env.repos.invoices.listForSubscription(subscription.id)[0].providerChargeId).toBeNull();
  });

  it('timeout → invoice stays pending and the state does not change', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.endTrial();
    env.provider.willTimeout();

    const run = await env.runBilling(subscription.id);

    expect(run.kind).toBe('pending');
    await env.verify.subscriptionIs(subscription.id, 'trialing');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['pending']);
  });

  it('upfront decline → 402, nothing persisted', async () => {
    const customer = env.seedCustomer(aCustomer());
    env.provider.willDecline();

    const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('basic').build());

    expect(res.status).toBe(402);
    expect(res.body.error).toMatchObject({ code: 'PAYMENT_DECLINED', details: { decline_code: 'card_declined' } });
    expect(env.provider.callCount).toBe(1);
    env.verify.nothingPersisted();
  });

  it('upfront timeout → 504, nothing persisted', async () => {
    const customer = env.seedCustomer(aCustomer());
    env.provider.willTimeout();

    const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('basic').build());

    expect(res.status).toBe(504);
    env.verify.nothingPersisted();
  });
});
