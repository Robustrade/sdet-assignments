import { describe, expect, it } from 'vitest';
import { aSubscriptionRequest, aWebhook, useTestContext } from '../../support';

/**
 * Every valid transition in the lifecycle diagram, driven through the real HTTP + DB stack by
 * the trigger that causes it in production (API call, scheduler tick, or provider webhook).
 * Invariants are checked before and after each transition.
 */
describe('Lifecycle — every valid transition', () => {
  const world = useTestContext();

  describe('trialing → active', () => {
    it('basic: trial ends, scheduler charges, provider succeeds', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.trialing();
      await ctx.invariants.assertAll(sub.id);

      ctx.clock.set(sub.trial_end);
      await ctx.runScheduler();

      const after = await ctx.api.getOk(sub.id);
      expect(after).toMatchObject({
        status: 'active',
        current_period_start: sub.trial_end,
        current_period_end: '2026-02-14T00:00:00.000Z',
        latest_invoice: { status: 'paid', amount: 1900 },
      });
      ctx.db.expectStatusPath(sub.id, ['trialing', 'active']);
      await ctx.invariants.assertAll(sub.id);
    });

    it('basic: scheduler does NOT charge before the trial ends', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.trialing();

      ctx.clock.advanceDays(13);
      await ctx.runScheduler();

      ctx.providerCalls.expectNoCalls();
      ctx.db.expectStatus(sub.id, 'trialing');
    });

    it('pro: charged at creation, provider succeeds', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();
      ctx.db.expectStatusPath(sub.id, ['trialing', 'active']);
      await ctx.invariants.assertAll(sub.id);
    });

    it('via webhook: payment.succeeded settles a first charge whose outcome was unknown', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation();

      await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).build());

      ctx.db.expectStatus(sub.id, 'active');
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('trialing → past_due', () => {
    it('trial ends and the first charge is declined', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.trialing();
      ctx.provider.respondWith('decline');

      ctx.clock.set(sub.trial_end);
      await ctx.runScheduler();

      expect(await ctx.api.getOk(sub.id)).toMatchObject({ status: 'past_due', latest_invoice: { status: 'failed' } });
      ctx.db.expectAttemptOutcomes(sub.id, ['declined']);
      ctx.db.expectNotifications(sub.id, ['payment_failed']);
      await ctx.invariants.assertAll(sub.id);
    });

    it('via webhook: payment.failed settles a first charge whose outcome was unknown', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout');

      await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(sub.latest_invoice!, sub.id).build());

      ctx.db.expectStatus(sub.id, 'past_due');
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('active → past_due', () => {
    it('renewal charge is declined', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();
      ctx.provider.respondWith('decline');

      ctx.clock.set(sub.current_period_end);
      await ctx.runScheduler();

      const after = await ctx.api.getOk(sub.id);
      expect(after.status).toBe('past_due');
      ctx.db.expectInvoiceStatuses(sub.id, ['paid', 'failed']);
      ctx.db.expectStatusPath(sub.id, ['trialing', 'active', 'past_due']);
      await ctx.invariants.assertAll(sub.id);
    });

    it('via webhook: payment.failed for a renewal whose outcome was unknown', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();
      ctx.provider.respondWith('timeout');
      ctx.clock.set(sub.current_period_end);
      await ctx.runScheduler();
      const renewal = (await ctx.api.getOk(sub.id)).latest_invoice!;
      expect(renewal.status).toBe('pending');

      await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(renewal, sub.id).build());

      ctx.db.expectStatus(sub.id, 'past_due');
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('past_due → active', () => {
    it('scheduled retry succeeds', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.pastDue();
      ctx.provider.respondWith('succeed');

      await ctx.journeys.nextRetry();

      expect(await ctx.api.getOk(sub.id)).toMatchObject({ status: 'active', latest_invoice: { status: 'paid' } });
      ctx.db.expectAttemptOutcomes(sub.id, ['declined', 'succeeded']);
      ctx.db.expectStatusPath(sub.id, ['trialing', 'past_due', 'active']);
      await ctx.invariants.assertAll(sub.id);
    });

    it('via webhook: payment.succeeded for a retry whose outcome was unknown', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.pastDue();
      ctx.provider.respondWith('timeout_but_charged');
      await ctx.journeys.nextRetry();
      ctx.db.expectStatus(sub.id, 'past_due');

      await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).build());

      ctx.db.expectStatus(sub.id, 'active');
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('past_due → canceled', () => {
    it('all 3 retries are declined', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.pastDue();
      ctx.provider.byDefault('decline');

      await ctx.journeys.nextRetry();
      await ctx.journeys.nextRetry();
      ctx.db.expectStatus(sub.id, 'past_due');
      await ctx.journeys.nextRetry();

      expect(await ctx.api.getOk(sub.id)).toMatchObject({ status: 'canceled', latest_invoice: { status: 'void' } });
      ctx.providerCalls.expectCallCount(4); // initial + 3 retries
      ctx.db.expectStatusPath(sub.id, ['trialing', 'past_due', 'canceled']);
      ctx.db.expectNotifications(sub.id, ['payment_failed', 'payment_failed', 'payment_failed', 'subscription_canceled']);
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('active → canceled', () => {
    it('customer cancels through the API', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();

      await ctx.api.cancelOk(sub.id);

      ctx.db.expectStatusPath(sub.id, ['trialing', 'active', 'canceled']);
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('trialing → canceled', () => {
    it('customer cancels during the trial, and is never charged afterwards', async () => {
      const ctx = world();
      const customer = ctx.seedCustomer();
      const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('basic').build());

      await ctx.api.cancelOk(sub.id);
      ctx.clock.set(sub.trial_end);
      ctx.clock.advanceDays(60);
      await ctx.runScheduler();

      ctx.providerCalls.expectNoCalls();
      ctx.db.expectStatusPath(sub.id, ['trialing', 'canceled']);
      await ctx.invariants.assertAll(sub.id);
    });
  });
});
