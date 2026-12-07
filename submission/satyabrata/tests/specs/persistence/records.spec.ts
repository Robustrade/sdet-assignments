import { describe, expect, it } from 'vitest';
import { aSubscriptionRequest, aWebhook, useTestContext } from '../../support';

/**
 * Persisted rows are checked at EVERY lifecycle stage, against both the API view and the
 * business rules — not just after creation.
 */
describe('Persistence — records at every lifecycle stage', () => {
  const world = useTestContext();

  it('subscription, invoice, attempt, audit and notification rows stay coherent through trial → active → renewal → cancel', async () => {
    const ctx = world();
    const customer = ctx.seedCustomer();
    const { repos } = ctx;

    // Stage 1: created (trialing)
    const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('basic').build());
    expect(repos.subscriptions.getById(sub.id)).toMatchObject({
      status: 'trialing',
      plan: 'basic',
      customer_id: customer.id,
      trial_end: '2026-01-15T00:00:00.000Z',
      retry_count: 0,
      next_retry_at: null,
    });
    expect(repos.invoices.listBySubscription(sub.id)).toEqual([]);
    expect(repos.audit.listBySubscription(sub.id)).toMatchObject([
      { event: 'CREATED', from_status: null, to_status: 'trialing', cause_type: 'api' },
    ]);
    await ctx.invariants.assertAll(sub.id);

    // Stage 2: trial ends → activated by the scheduler
    ctx.clock.set(sub.trial_end);
    await ctx.runScheduler();
    const [firstInvoice] = repos.invoices.listBySubscription(sub.id);
    expect(firstInvoice).toMatchObject({
      kind: 'initial',
      amount: 1900,
      currency: 'USD',
      status: 'paid',
      period_start: '2026-01-15T00:00:00.000Z',
      period_end: '2026-02-14T00:00:00.000Z',
    });
    expect(repos.attempts.listByInvoice(firstInvoice!.id)).toMatchObject([
      {
        attempt_no: 1,
        idempotency_key: `${firstInvoice!.id}:attempt-1`,
        outcome: 'succeeded',
        provider_calls: 1,
        provider_charge_id: ctx.provider.chargeIdFor(`${firstInvoice!.id}:attempt-1`),
        settled_by: expect.stringMatching(/^scheduler:/),
      },
    ]);
    expect(repos.audit.listBySubscription(sub.id).at(-1)).toMatchObject({
      event: 'FIRST_CHARGE_SUCCEEDED',
      from_status: 'trialing',
      to_status: 'active',
      cause_type: 'scheduler',
    });
    await ctx.invariants.assertAll(sub.id);

    // Stage 3: renewal
    ctx.clock.set('2026-02-14T00:00:00.000Z');
    await ctx.runScheduler();
    const invoices = repos.invoices.listBySubscription(sub.id);
    expect(invoices.map((i) => [i.kind, i.status, i.period_start])).toEqual([
      ['initial', 'paid', '2026-01-15T00:00:00.000Z'],
      ['renewal', 'paid', '2026-02-14T00:00:00.000Z'],
    ]);
    expect(repos.subscriptions.getById(sub.id).current_period_end).toBe('2026-03-16T00:00:00.000Z');
    await ctx.invariants.assertAll(sub.id);

    // Stage 4: cancel
    ctx.clock.advanceDays(2);
    await ctx.api.cancelOk(sub.id);
    expect(repos.subscriptions.getById(sub.id)).toMatchObject({ status: 'canceled', canceled_at: '2026-02-16T00:00:00.000Z' });
    expect(repos.notifications.listBySubscription(sub.id).map((n) => n.kind)).toEqual([
      'subscription_activated',
      'subscription_canceled',
    ]);
    await ctx.invariants.assertAll(sub.id);
  });

  it('a payment failure is recorded as a failed invoice + declined attempt, never as a success', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();

    const [invoice] = ctx.repos.invoices.listBySubscription(sub.id);
    expect(invoice).toMatchObject({ status: 'failed', amount: 4900 });
    expect(ctx.repos.attempts.listByInvoice(invoice!.id)).toMatchObject([
      { outcome: 'declined', failure_reason: 'card_declined', provider_charge_id: null },
    ]);
    expect(ctx.repos.subscriptions.getById(sub.id)).toMatchObject({
      status: 'past_due',
      retry_count: 0,
      next_retry_at: '2026-01-04T00:00:00.000Z',
    });
    await ctx.invariants.assertAll(sub.id);
  });

  it('webhook events are recorded with their outcome — processed, ignored and redelivered', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const settle = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_a').build();
    const lateFail = aWebhook().paymentFailed().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_b').build();

    await ctx.webhooks.deliverTimes(settle, 3);
    await ctx.webhooks.deliver(lateFail);

    expect(ctx.repos.webhookEvents.listBySubscription(sub.id)).toMatchObject([
      { event_id: 'evt_a', type: 'payment.succeeded', result: 'processed', reason: null, received_count: 3 },
      { event_id: 'evt_b', type: 'payment.failed', result: 'ignored', reason: 'invoice_already_paid', received_count: 1 },
    ]);
    await ctx.invariants.assertAll(sub.id);
  });

  it('refunds are persisted on the invoice and audited without changing the lifecycle', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active();

    await ctx.webhooks.deliver(aWebhook().refunded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_refund').build());

    ctx.db.expectInvoiceStatuses(sub.id, ['refunded']);
    ctx.db.expectStatus(sub.id, 'active');
    expect(ctx.repos.audit.listBySubscription(sub.id).at(-1)).toMatchObject({
      event: 'INVOICE_REFUNDED',
      from_status: 'active',
      to_status: 'active',
      cause_type: 'webhook',
      cause_ref: 'evt_refund',
    });
    await ctx.invariants.assertAll(sub.id);
  });

  it('isolation: every test starts from an empty database', () => {
    world().db.expectEmpty();
  });
});
