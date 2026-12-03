import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aPaymentSucceededEvent } from '../support/builders';
import { TestEnvironment } from '../support/TestEnvironment';

let env: TestEnvironment;
beforeEach(() => (env = TestEnvironment.create()));
afterEach(() => env.close());

describe('persisted state matches the API and the rules at every stage', () => {
  it('trialing → past_due → (retry) active → renewal → canceled', async () => {
    const { subscription } = await env.given.trialingSubscription();
    const id = subscription.id;
    await env.verify.holdsInvariants(id);
    expect(env.verify.invoiceStatuses(id)).toEqual([]);

    // trial ends, first charge declined
    env.endTrial();
    env.provider.willDecline();
    await env.runBilling(id);
    await env.verify.holdsInvariants(id);
    expect(env.verify.invoiceStatuses(id)).toEqual(['failed']);
    expect(env.repos.subscriptions.findById(id)!.failedAttempts).toBe(1);

    // retry succeeds
    env.clock.advanceDays(1);
    await env.runBilling(id);
    await env.verify.holdsInvariants(id);
    expect(env.verify.invoiceStatuses(id)).toEqual(['failed', 'paid']);
    const afterRetry = env.repos.subscriptions.findById(id)!;
    expect(afterRetry.failedAttempts).toBe(0);
    expect(afterRetry.nextBillingAt).toBe('2026-02-15T09:00:00.000Z');

    // renewal 30 days later
    env.clock.advanceDays(30);
    await env.runBilling(id);
    await env.verify.holdsInvariants(id);
    expect(env.verify.invoiceStatuses(id)).toEqual(['failed', 'paid', 'paid']);

    // customer cancels
    await env.api.cancelSubscription(id);
    await env.verify.holdsInvariants(id);

    expect(env.verify.auditTrail(id)).toEqual([
      '∅->trialing',
      'trialing->past_due',
      'past_due->active',
      'active->active',
      'active->canceled',
    ]);
    const sources = env.repos.auditLog.listFor(id).map((e) => e.source);
    expect(sources).toEqual(['api', 'billing', 'billing', 'billing', 'api']);
  });

  it('audit entries reference the invoice or webhook event that caused them', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    const event = aPaymentSucceededEvent().forInvoice(invoice).build();

    await env.webhooks.deliver(event);

    const last = env.repos.auditLog.listFor(subscription.id).at(-1)!;
    expect(last).toMatchObject({ toStatus: 'active', source: 'webhook', reference: event.event_id });
    await env.verify.holdsInvariants(subscription.id);
  });

  it('webhook event record carries the subscription, invoice and outcome', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    const event = aPaymentSucceededEvent().forInvoice(invoice).build();

    await env.webhooks.deliver(event);

    expect(env.repos.webhookEvents.find(event.event_id as string)).toMatchObject({
      type: 'payment.succeeded',
      subscriptionId: subscription.id,
      invoiceId: invoice.id,
      outcome: 'applied',
      reason: null,
      deliveryCount: 1,
    });
  });
});

describe('no contradictory records', () => {
  it('a subscription is never active with only failed invoices', async () => {
    const { subscription } = await env.given.pastDueSubscription();
    env.provider.willDecline();
    await env.runBilling(subscription.id);

    await env.verify.subscriptionIs(subscription.id, 'past_due');
    await env.verify.holdsInvariants(subscription.id);
  });

  it('the repository refuses to settle an invoice twice', () => {
    // guards the DB layer directly: a second settle on the same invoice must fail loudly
    return env.given.activeSubscription().then(({ subscription }) => {
      const [paid] = env.repos.invoices.listForSubscription(subscription.id);
      expect(() => env.repos.invoices.markFailed(paid.id)).toThrow(/not 'pending'/);
    });
  });

  it('a failed webhook transaction leaves no partial writes', async () => {
    const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
    // make the subscription update blow up half way through the webhook
    env.db.exec(`CREATE TRIGGER boom BEFORE UPDATE ON subscriptions BEGIN SELECT RAISE(ABORT, 'boom'); END;`);

    const res = await env.webhooks.deliver(aPaymentSucceededEvent().forInvoice(invoice).build());

    expect(res.status).toBe(500);
    env.db.exec('DROP TRIGGER boom');
    expect(env.verify.invoiceStatuses(subscription.id)).toEqual(['pending']);
    expect(env.repos.webhookEvents.listAll()).toHaveLength(0);
    await env.verify.holdsInvariants(subscription.id);
  });
});
