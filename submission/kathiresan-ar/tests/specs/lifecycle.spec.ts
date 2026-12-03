import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aCustomer, aPaymentFailedEvent, aPaymentSucceededEvent, aSubscriptionRequest } from '../support/builders';
import { TestEnvironment } from '../support/TestEnvironment';

let env: TestEnvironment;
beforeEach(() => (env = TestEnvironment.create()));
afterEach(() => env.close());

describe('valid transitions', () => {
  it('trialing → active when the first charge succeeds at trial end', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.endTrial();
    env.provider.willSucceed();

    await env.runBilling(subscription.id);

    await env.verify.subscriptionIs(subscription.id, 'active');
    expect(env.verify.auditTrail(subscription.id)).toEqual(['∅->trialing', 'trialing->active']);
  });

  it('trialing → past_due when the first charge is declined', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.endTrial();
    env.provider.willDecline();

    await env.runBilling(subscription.id);

    await env.verify.subscriptionIs(subscription.id, 'past_due');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['failed']);
  });

  it('active → past_due when the renewal charge fails (via webhook)', async () => {
    const { subscription } = await env.given.activeSubscription();
    env.clock.advanceDays(30);
    env.provider.willTimeout();
    await env.runBilling(subscription.id);
    const renewal = env.repos.invoices.findPending(subscription.id)!;

    await env.webhooks.deliver(aPaymentFailedEvent().forInvoice(renewal).build());

    await env.verify.subscriptionIs(subscription.id, 'past_due');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['paid', 'failed']);
  });

  it('past_due → active when a retry succeeds', async () => {
    const { subscription } = await env.given.pastDueSubscription();
    env.provider.willSucceed();

    await env.runBilling(subscription.id);

    await env.verify.subscriptionIs(subscription.id, 'active');
    expect(env.repos.subscriptions.findById(subscription.id)!.failedAttempts).toBe(0);
  });

  it('past_due → canceled once retries are exhausted (3 failed attempts)', async () => {
    const { subscription } = await env.given.pastDueSubscription(); // attempt 1 failed
    env.provider.willDecline().willDecline();

    await env.runBilling(subscription.id); // attempt 2
    await env.verify.subscriptionIs(subscription.id, 'past_due');
    await env.runBilling(subscription.id); // attempt 3

    await env.verify.subscriptionIs(subscription.id, 'canceled');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['failed', 'failed', 'failed']);
    expect(env.repos.auditLog.listFor(subscription.id).at(-1)!.cause).toMatch(/charge_declined/);
  });

  it('active → canceled via API', async () => {
    const { subscription } = await env.given.activeSubscription();
    const res = await env.api.cancelSubscription(subscription.id);
    expect(res.status).toBe(200);
    await env.verify.subscriptionIs(subscription.id, 'canceled');
  });

  it('trialing → canceled via API', async () => {
    const { subscription } = await env.given.trialingSubscription();
    const res = await env.api.cancelSubscription(subscription.id);
    expect(res.status).toBe(200);
    await env.verify.subscriptionIs(subscription.id, 'canceled');
  });
});

describe('invalid transitions are impossible', () => {
  it('canceled → active: a stray payment.succeeded webhook does not reactivate', async () => {
    // a charge is in flight when the customer cancels; the provider later reports success
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    await env.api.cancelSubscription(subscription.id);

    const res = await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    expect(res.body).toEqual({ result: 'ignored', reason: 'subscription_canceled' });
    await env.verify.subscriptionIs(subscription.id, 'canceled');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['pending']);
  });

  it('canceled → past_due: a payment.failed webhook is ignored', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    await env.api.cancelSubscription(subscription.id);

    await env.webhooks.deliver(aPaymentFailedEvent().forInvoice(invoice).build());

    await env.verify.subscriptionIs(subscription.id, 'canceled');
  });

  it('canceled subscriptions are never billed again', async () => {
    const { subscription } = await env.given.canceledSubscription();
    env.clock.advanceDays(60);

    const run = await env.runBilling(subscription.id);

    expect(run).toEqual({ kind: 'skipped', reason: 'canceled' });
    env.verify.providerNotCalled();
  });

  it('past_due → canceled via API is rejected (only retries exhausted may cancel past_due)', async () => {
    const { subscription } = await env.given.pastDueSubscription();

    const res = await env.api.cancelSubscription(subscription.id);

    expect(res.status).toBe(409);
    await env.verify.subscriptionIs(subscription.id, 'past_due');
  });

  it('active does not regress when payment.failed arrives after payment.succeeded for the same invoice', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    const late = await env.webhooks.deliver(aPaymentFailedEvent().forInvoice(invoice).build());

    expect(late.body).toEqual({ result: 'ignored', reason: 'invoice_already_settled' });
    await env.verify.subscriptionIs(subscription.id, 'active');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['paid']);
  });
});

describe('plan rules', () => {
  it('pro: 14-day trial, no charge before the trial ends', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.clock.advanceDays(13);

    const run = await env.runBilling(subscription.id);

    expect(run).toEqual({ kind: 'skipped', reason: 'not_due' });
    env.verify.providerNotCalled();
    await env.verify.subscriptionIs(subscription.id, 'trialing');
  });

  it('pro: charged 4900 USD when the trial ends', async () => {
    const { subscription } = await env.given.trialingSubscription();
    env.endTrial();

    await env.runBilling(subscription.id);

    expect(env.provider.lastCall()).toMatchObject({ amount: 4900, currency: 'USD' });
  });

  it('basic: no trial, charged 1900 USD at creation, next bill in 30 days', async () => {
    const customer = env.seedCustomer(aCustomer());

    const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('basic').build());

    expect(env.provider.lastCall()).toMatchObject({ amount: 1900, currency: 'USD' });
    expect(res.body.next_billing_at).toBe('2026-01-31T09:00:00.000Z');
  });
});
