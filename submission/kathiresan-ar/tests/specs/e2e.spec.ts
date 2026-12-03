import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aCustomer, aPaymentFailedEvent, aPaymentSucceededEvent, aSubscriptionRequest } from '../support/builders';
import { TestEnvironment } from '../support/TestEnvironment';

let env: TestEnvironment;
beforeEach(() => (env = TestEnvironment.create()));
afterEach(() => env.close());

describe('end to end', () => {
  it('pro customer: trial → charge times out → webhook resolves → duplicates & stale events → cancel → stray webhook', async () => {
    const customer = env.seedCustomer(aCustomer().withPaymentMethod('pm_test_visa_4242'));

    // 1. sign up
    const created = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('pro').build());
    expect(created.status).toBe(201);
    const id = created.body.id;
    env.verify.providerNotCalled();

    // 2. trial ends, provider times out
    env.endTrial();
    env.provider.willTimeout();
    await env.runBilling(id);
    expect(env.provider.callCount).toBe(1);
    const [invoice] = env.repos.invoices.listForSubscription(id);
    await env.verify.subscriptionIs(id, 'trialing');

    // 3. provider confirms via webhook, then redelivers it, then sends a stale failure
    const success = aPaymentSucceededEvent().forInvoice(invoice).build();
    expect((await env.webhooks.deliver(success)).body.result).toBe('applied');
    expect((await env.webhooks.deliver(success)).body.result).toBe('duplicate');
    expect((await env.webhooks.deliver(aPaymentFailedEvent().forInvoice(invoice).build())).body.result).toBe('ignored');
    await env.verify.subscriptionIs(id, 'active');
    await env.verify.holdsInvariants(id);

    // 4. cancel, then a forged and a genuine late webhook arrive
    expect((await env.api.cancelSubscription(id)).status).toBe(200);
    expect((await env.webhooks.deliverWithForgedSignature(success)).status).toBe(401);
    await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    // 5. final state
    await env.verify.subscriptionIs(id, 'canceled');
    await env.verify.holdsInvariants(id);
    expect(env.provider.callCount).toBe(1);
    expect(env.verify.invoiceStatuses(id)).toEqual(['paid']);
    expect(env.verify.auditTrail(id)).toEqual(['∅->trialing', 'trialing->active', 'active->canceled']);
    expect(env.repos.webhookEvents.listAll().map((e) => [e.outcome, e.deliveryCount])).toEqual([
      ['applied', 2],
      ['ignored', 1],
      ['ignored', 1],
    ]);

    // 6. later billing runs do nothing
    env.clock.advanceDays(45);
    await env.runBilling(id);
    expect(env.provider.callCount).toBe(1);
  });
});
