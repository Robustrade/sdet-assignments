import { describe, expect, it } from 'vitest';
import { aWebhook, TestContextFactory, useTestContext } from '../../support';

describe('Retries — dunning and unknown-outcome re-sends', () => {
  const world = useTestContext();

  it('retries happen on schedule, not before', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();

    ctx.clock.advanceDays(2);
    await ctx.runScheduler();
    ctx.providerCalls.expectCallCount(1);

    ctx.clock.advanceDays(1); // = next_retry_at
    await ctx.runScheduler();
    ctx.providerCalls.expectCallCount(2);
    await ctx.invariants.assertAll(sub.id);
  });

  it('recovers on the last allowed retry (decline, decline, succeed)', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();
    ctx.provider.respondWith('decline', 'decline', 'succeed');

    await ctx.journeys.nextRetry();
    await ctx.invariants.assertAll(sub.id);
    await ctx.journeys.nextRetry();
    await ctx.invariants.assertAll(sub.id);
    await ctx.journeys.nextRetry();

    expect(ctx.repos.subscriptions.getById(sub.id)).toMatchObject({ status: 'active', retry_count: 0, next_retry_at: null });
    ctx.db.expectAttemptOutcomes(sub.id, ['declined', 'declined', 'declined', 'succeeded']);
    ctx.db.expectInvoiceStatuses(sub.id, ['paid']);
    await ctx.invariants.assertAll(sub.id);
  });

  it('stops charging once retries are exhausted', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();
    ctx.provider.byDefault('decline');
    for (let i = 0; i < 3; i++) await ctx.journeys.nextRetry();
    ctx.db.expectStatus(sub.id, 'canceled');

    for (let i = 0; i < 5; i++) await ctx.journeys.nextRetry();

    ctx.providerCalls.expectCallCount(4);
    await ctx.invariants.assertAll(sub.id);
  });

  it('honours a configurable retry budget (maxRetries = 1)', async () => {
    // Same factory, different configuration — closed by the shared afterEach.
    const custom = TestContextFactory.create({ billingConfig: { maxRetries: 1, retryIntervalDays: 3 } });
    const { sub } = await custom.journeys.pastDue();
    custom.provider.byDefault('decline');

    await custom.journeys.nextRetry();

    custom.db.expectStatus(sub.id, 'canceled');
    custom.providerCalls.expectCallCount(2);
    await custom.invariants.assertAll(sub.id);
  });

  describe('unknown outcome (timeout)', () => {
    it('the scheduler re-sends the SAME attempt with the SAME idempotency key', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout');
      ctx.provider.respondWith('succeed');

      await ctx.runScheduler();

      const key = `${sub.latest_invoice!.id}:attempt-1`;
      expect(ctx.providerCalls.idempotencyKeys(sub.id)).toEqual([key, key]);
      expect(ctx.repos.attempts.listBySubscription(sub.id)).toMatchObject([{ attempt_no: 1, provider_calls: 2, outcome: 'succeeded' }]);
      ctx.db.expectStatus(sub.id, 'active');
      await ctx.invariants.assertAll(sub.id);
    });

    it('timed out but actually charged → re-send is deduped by the provider: customer charged exactly once', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout_but_charged');

      await ctx.runScheduler();

      ctx.providerCalls.expectCallCount(2);
      ctx.providerCalls.expectCapturedCharges(sub.id, 1);
      ctx.db.expectStatus(sub.id, 'active');
      await ctx.invariants.assertAll(sub.id);
    });

    it('webhook settles it first → the scheduler has nothing left to re-send', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout_but_charged');

      await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).build());
      await ctx.runScheduler();

      ctx.providerCalls.expectCallCount(1);
      ctx.providerCalls.expectCapturedCharges(sub.id, 1);
      await ctx.invariants.assertAll(sub.id);
    });

    it('repeated timeouts never fabricate a state change', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout');
      ctx.provider.byDefault('timeout');

      for (let i = 0; i < 3; i++) await ctx.runScheduler();

      ctx.db.expectStatus(sub.id, 'trialing');
      ctx.db.expectInvoiceStatuses(sub.id, ['pending']);
      ctx.db.expectNotifications(sub.id, []);
      await ctx.invariants.assertAll(sub.id);
    });
  });
});
