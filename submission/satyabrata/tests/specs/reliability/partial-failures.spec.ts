import { describe, expect, it } from 'vitest';
import { aSubscriptionRequest, aWebhook, useTestContext } from '../../support';

/**
 * Failures part-way through a multi-step operation. Faults are injected (ScriptedFaultInjector)
 * inside the DB transaction at named points to prove rollback and recovery.
 */
describe('Partial failures & transactional consistency', () => {
  const world = useTestContext();

  it('DB failure during creation → 500, nothing persisted, nothing charged', async () => {
    const ctx = world();
    const customer = ctx.seedCustomer();
    const before = ctx.db.snapshot();
    ctx.faults.failNext('subscription.create');

    const res = await ctx.api.createSubscription(aSubscriptionRequest().for(customer).onPlan('pro').build());

    expect(res).toEqual({ status: 500, body: { error: 'internal_error' } });
    ctx.db.expectUnchangedSince(before); // no orphan subscription, no orphan audit row
    ctx.providerCalls.expectNoCalls();
  });

  it('charge succeeded but recording it failed → attempt stays pending (not lost), webhook reconciles, charged once', async () => {
    const ctx = world();
    const customer = ctx.seedCustomer();
    ctx.faults.failNext('billing.settle');

    const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());

    // Money moved, but our settle transaction rolled back as a unit.
    ctx.providerCalls.expectCapturedCharges(sub.id, 1);
    expect(sub).toMatchObject({ status: 'trialing', latest_invoice: { status: 'pending' } });
    expect(ctx.repos.attempts.listBySubscription(sub.id)).toMatchObject([{ outcome: 'pending', provider_calls: 1 }]);
    ctx.db.expectNotifications(sub.id, []);
    await ctx.invariants.assertAll(sub.id);

    // The provider's webhook arrives and reconciles through the same applyOutcome() path.
    const chargeId = ctx.provider.capturedCharges[0]!.chargeId;
    await ctx.webhooks.deliver(aWebhook().paymentSucceeded(chargeId).forInvoice(sub.latest_invoice!, sub.id).build());

    expect(ctx.repos.attempts.listBySubscription(sub.id)).toMatchObject([{ outcome: 'succeeded', provider_charge_id: chargeId }]);
    ctx.db.expectStatus(sub.id, 'active');
    ctx.providerCalls.expectCallCount(1);
    await ctx.invariants.assertAll(sub.id);
  });

  it('an unsettled (pending) attempt is not blindly re-charged by the scheduler', async () => {
    const ctx = world();
    const customer = ctx.seedCustomer();
    ctx.faults.failNext('billing.settle');
    const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());

    ctx.clock.advanceDays(1);
    await ctx.runScheduler();

    ctx.providerCalls.expectCallCount(1);
    await ctx.invariants.assertAll(sub.id);
  });

  it('webhook processing fails mid-way → full rollback (event_id NOT consumed) → redelivery succeeds', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const event = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_retry_me').build();
    const before = ctx.db.snapshot();
    ctx.faults.failNext('webhook.apply');

    const failed = await ctx.webhooks.deliver(event);

    expect(failed).toEqual({ status: 500, body: { error: 'internal_error' } }); // provider will redeliver
    ctx.db.expectUnchangedSince(before);
    ctx.db.expectNoWebhookEvent('evt_retry_me');

    const redelivered = await ctx.webhooks.deliver(event);

    expect(redelivered.body).toEqual({ status: 'processed' });
    ctx.db.expectWebhookEvent('evt_retry_me', { result: 'processed', received_count: 1 });
    ctx.db.expectStatus(sub.id, 'active');
    await ctx.invariants.assertAll(sub.id);
  });

  it('a cancel during an in-flight charge voids the invoice; a later success webhook cannot resurrect it', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout_but_charged');

    await ctx.api.cancelOk(sub.id);
    const res = await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).build());

    expect(res.body).toEqual({ status: 'ignored', reason: 'subscription_canceled' });
    ctx.db.expectInvoiceStatuses(sub.id, ['void']);
    ctx.db.expectStatus(sub.id, 'canceled');
    // Known gap, surfaced deliberately: money was captured for a voided invoice → needs a refund flow.
    ctx.providerCalls.expectCapturedCharges(sub.id, 1);
    await ctx.invariants.assertAll(sub.id);
  });
});
