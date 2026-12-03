import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aPaymentFailedEvent, aPaymentRefundedEvent, aPaymentSucceededEvent } from '../support/builders';
import { TestEnvironment } from '../support/TestEnvironment';

let env: TestEnvironment;
beforeEach(() => (env = TestEnvironment.create()));
afterEach(() => env.close());

describe('duplicate delivery (same event_id)', () => {
  it('applies the transition exactly once', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    const event = aPaymentSucceededEvent().forInvoice(invoice).build();

    const first = await env.webhooks.deliver(event);
    const second = await env.webhooks.deliver(event);

    expect(first.body).toEqual({ result: 'applied' });
    expect(second.body).toEqual({ result: 'duplicate' });
    await env.verify.subscriptionIs(subscription.id, 'active');
    expect(env.verify.auditTrail(subscription.id)).toEqual(['∅->trialing', 'trialing->active']);
  });

  it('does not create extra invoices or charges, and records the redelivery', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    const event = aPaymentSucceededEvent().forInvoice(invoice).build();

    for (let i = 0; i < 3; i++) await env.webhooks.deliver(event);

    expect(env.repos.invoices.listForSubscription(subscription.id)).toHaveLength(1);
    env.verify.providerNotCalled();
    const stored = env.repos.webhookEvents.listAll();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ eventId: event.event_id, outcome: 'applied', deliveryCount: 3 });
  });

  it('a duplicate failure does not count as a second failed attempt', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    const event = aPaymentFailedEvent().forInvoice(invoice).build();

    await env.webhooks.deliver(event);
    await env.webhooks.deliver(event);

    expect(env.repos.subscriptions.findById(subscription.id)!.failedAttempts).toBe(1);
    await env.verify.subscriptionIs(subscription.id, 'past_due');
  });

  it('a different event_id for an already-settled invoice is ignored, not re-applied', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    const res = await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    expect(res.body).toEqual({ result: 'ignored', reason: 'invoice_already_settled' });
    expect(env.repos.auditLog.listFor(subscription.id)).toHaveLength(2);
  });
});

describe('out-of-order and stale events', () => {
  it('success after failure for the same invoice does not flip the outcome', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    await env.webhooks.deliver(aPaymentFailedEvent().forInvoice(invoice).build());

    await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    await env.verify.subscriptionIs(subscription.id, 'past_due');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['failed']);
  });

  it('a late failure for an old, paid invoice does not touch the current state', async () => {
    const { subscription } = await env.given.activeSubscription();
    const [paid] = env.repos.invoices.listForSubscription(subscription.id);

    const res = await env.webhooks.deliver(aPaymentFailedEvent().forInvoice(paid).build());

    expect(res.body.result).toBe('ignored');
    await env.verify.subscriptionIs(subscription.id, 'active');
  });
});

describe('authentic but unusable events are recorded as ignored', () => {
  it('unknown subscription', async () => {
    const res = await env.webhooks.deliver(aPaymentSucceededEvent().forSubscription('sub_ghost').build());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ result: 'ignored', reason: 'unknown_subscription' });
    expect(env.repos.webhookEvents.listAll()[0]).toMatchObject({ outcome: 'ignored', reason: 'unknown_subscription' });
  });

  it('amount does not match the invoice', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();

    const res = await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).withAmount(100).build());

    expect(res.body).toEqual({ result: 'ignored', reason: 'amount_mismatch' });
    await env.verify.subscriptionIs(subscription.id, 'trialing');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['pending']);
  });
});

describe('payment.refunded', () => {
  it('marks the invoice refunded without changing the subscription state', async () => {
    const { subscription } = await env.given.activeSubscription();
    const [paid] = env.repos.invoices.listForSubscription(subscription.id);

    await env.webhooks.deliver(aPaymentRefundedEvent().forInvoice(paid).build());

    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['refunded']);
    await env.verify.subscriptionIs(subscription.id, 'active');
  });
});
