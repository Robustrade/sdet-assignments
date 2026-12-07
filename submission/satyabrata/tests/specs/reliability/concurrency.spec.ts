import { describe, expect, it } from 'vitest';
import { aWebhook, useTestContext } from '../../support';

/**
 * Bonus: concurrent delivery. Requests are fired in parallel through HTTP. SQLite (node:sqlite)
 * runs synchronously inside one process, so this proves request-level interleaving is safe —
 * not database lock contention (see Known Limitations).
 */
describe('Concurrent webhook delivery (bonus)', () => {
  const world = useTestContext();

  it('the same event delivered 10× in parallel is applied exactly once', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const event = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_race').build();

    const responses = await Promise.all(Array.from({ length: 10 }, () => ctx.webhooks.deliver(event)));

    const statuses = responses.map((r) => (r.body as { status: string }).status);
    expect(statuses.filter((s) => s === 'processed')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'duplicate')).toHaveLength(9);
    ctx.db.expectWebhookEvent('evt_race', { result: 'processed', received_count: 10 });
    ctx.db.expectNotifications(sub.id, ['subscription_activated']);
    await ctx.invariants.assertAll(sub.id);
  });

  it('conflicting events (succeeded vs failed) raced for the same invoice → exactly one wins, state is legal', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const invoice = sub.latest_invoice!;

    const responses = await Promise.all([
      ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(invoice, sub.id).withEventId('evt_s').build()),
      ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(invoice, sub.id).withEventId('evt_f').build()),
    ]);

    const processed = responses.filter((r) => (r.body as { status: string }).status === 'processed');
    expect(processed).toHaveLength(1);
    expect(['active', 'past_due']).toContain(ctx.repos.subscriptions.getById(sub.id).status);
    await ctx.invariants.assertAll(sub.id);
  });

  it('cancel landing while a renewal charge is in flight: stays canceled, invoice voided, captured charge left for refund', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active();
    ctx.clock.set(sub.current_period_end);
    ctx.provider.whileNextChargeInFlight(() => ctx.api.cancelOk(sub.id));

    await ctx.runScheduler();

    ctx.db.expectStatus(sub.id, 'canceled');
    ctx.db.expectInvoiceStatuses(sub.id, ['paid', 'void']);
    // The provider answered "succeeded" after the cancel committed: the outcome is NOT applied
    // (no reactivation), the attempt stays pending as a durable flag for reconciliation.
    ctx.db.expectAttemptOutcomes(sub.id, ['succeeded', 'pending']);
    ctx.providerCalls.expectCapturedCharges(sub.id, 2); // known gap: needs an automatic refund
    await ctx.invariants.assertAll(sub.id);
  });

  it('two scheduler ticks racing each other bill a period only once', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active();
    ctx.clock.set(sub.current_period_end);
    ctx.provider.whileNextChargeInFlight(() => ctx.runScheduler());

    await ctx.runScheduler();

    ctx.providerCalls.expectCallCount(2); // creation + one renewal
    ctx.db.expectInvoiceStatuses(sub.id, ['paid', 'paid']);
    await ctx.invariants.assertAll(sub.id);
  });
});
