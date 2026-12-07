import { describe, expect, it } from 'vitest';
import { aSubscriptionRequest, aWebhook, useTestContext } from '../../support';

/**
 * What the service asks the payment provider to do — exact arguments, exact counts — and how
 * it behaves for each outcome the provider can return.
 */
describe('Payment provider interaction (mocked)', () => {
  const world = useTestContext();

  describe('arguments', () => {
    it('charges the plan price, the right customer and payment method, with a per-attempt idempotency key', async () => {
      const ctx = world();
      const customer = ctx.seedCustomer();

      const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());

      ctx.providerCalls.expectCallCount(1);
      ctx.providerCalls.expectNthCall(1, {
        subscriptionId: sub.id,
        invoiceId: sub.latest_invoice!.id,
        customerId: customer.id,
        paymentMethodId: customer.paymentMethods[0]!.id,
        amount: 4900,
        currency: 'USD',
        idempotencyKey: `${sub.latest_invoice!.id}:attempt-1`,
      });
    });

    it('uses the same plan price at trial-end billing as at creation (basic = 1900)', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.trialing();

      ctx.clock.set(sub.trial_end);
      await ctx.runScheduler();

      expect(ctx.provider.calls).toMatchObject([{ amount: 1900, currency: 'USD', subscriptionId: sub.id }]);
    });
  });

  describe('called exactly once per genuine billing attempt', () => {
    it('once for creation, once per renewal — never twice for the same period', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();

      ctx.clock.set(sub.current_period_end);
      await ctx.runScheduler();
      await ctx.runScheduler(); // second tick at the same moment must not re-bill
      await ctx.runScheduler();

      ctx.providerCalls.expectCallCount(2);
      ctx.providerCalls.expectCapturedCharges(sub.id, 2);
      await ctx.invariants.assertAll(sub.id);
    });

    it('each dunning retry is a new attempt with a new idempotency key', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.pastDue();
      ctx.provider.respondWith('decline', 'succeed');

      await ctx.journeys.nextRetry();
      await ctx.journeys.nextRetry();

      const invoiceId = sub.latest_invoice!.id;
      expect(ctx.providerCalls.idempotencyKeys(sub.id)).toEqual([
        `${invoiceId}:attempt-1`,
        `${invoiceId}:attempt-2`,
        `${invoiceId}:attempt-3`,
      ]);
      ctx.providerCalls.expectCapturedCharges(sub.id, 1);
    });
  });

  describe('NOT called when no charge is required', () => {
    it('rejected creation', async () => {
      const ctx = world();
      await ctx.api.createSubscription(aSubscriptionRequest().withCustomerId('cust_ghost').onPlan('pro').withPaymentMethod('pm_x').build());
      ctx.providerCalls.expectNoCalls();
    });

    it('trial plan at creation', async () => {
      const ctx = world();
      await ctx.journeys.trialing();
      ctx.providerCalls.expectNoCalls();
    });

    it('webhook delivery (including replays) never triggers a charge', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
      const callsBefore = ctx.provider.calls.length;

      await ctx.webhooks.deliverTimes(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).build(), 3);

      ctx.providerCalls.expectCallCount(callsBefore);
    });

    it('cancellation', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.trialing();
      await ctx.api.cancelOk(sub.id);
      ctx.providerCalls.expectNoCalls();
    });
  });

  describe('behaviour per provider outcome', () => {
    it('success → active, invoice paid, charge id stored', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();
      const [attempt] = ctx.repos.attempts.listBySubscription(sub.id);
      expect(attempt).toMatchObject({ outcome: 'succeeded', provider_charge_id: 'ch_001' });
    });

    it('decline → past_due (not active, not canceled), invoice failed, retry scheduled', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.pastDue();
      expect(sub.latest_invoice!.status).toBe('failed');
      expect(ctx.repos.subscriptions.getById(sub.id).next_retry_at).toBe('2026-01-04T00:00:00.000Z');
      await ctx.invariants.assertAll(sub.id);
    });

    it('timeout → state unchanged, invoice pending, attempt recorded as timeout (outcome unknown)', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout');

      expect(ctx.repos.attempts.listBySubscription(sub.id)).toMatchObject([{ outcome: 'timeout', provider_calls: 1 }]);
      ctx.db.expectNotifications(sub.id, []);
      await ctx.invariants.assertAll(sub.id);
    });
  });
});
