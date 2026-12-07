import { describe, expect, it } from 'vitest';
import { aWebhook, useTestContext } from '../../support';

/** Webhooks arriving late or in an order that contradicts what is already known. */
describe('Out-of-order and stale webhook delivery', () => {
  const world = useTestContext();

  it('payment.failed arriving AFTER payment.succeeded for the same invoice does not regress an active subscription', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const invoice = sub.latest_invoice!;

    await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(invoice, sub.id).withEventId('evt_ok').build());
    const late = await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(invoice, sub.id).withEventId('evt_late_fail').build());

    expect(late.body).toEqual({ status: 'ignored', reason: 'invoice_already_paid' });
    expect(await ctx.api.getOk(sub.id)).toMatchObject({ status: 'active', latest_invoice: { status: 'paid' } });
    ctx.db.expectNotifications(sub.id, ['subscription_activated']);
    await ctx.invariants.assertAll(sub.id);
  });

  it("a late webhook for LAST period's invoice does not affect the current period", async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active();
    const oldInvoice = sub.latest_invoice!;
    ctx.clock.set(sub.current_period_end);
    await ctx.runScheduler(); // renewal paid
    const before = ctx.db.snapshot();

    const res = await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(oldInvoice, sub.id).withEventId('evt_old').build());

    expect(res.body).toEqual({ status: 'ignored', reason: 'invoice_already_paid' });
    expect({ ...ctx.db.snapshot(), webhook_events: [] }).toEqual({ ...before, webhook_events: [] });
    await ctx.invariants.assertAll(sub.id);
  });

  it('a refund arriving before the payment is confirmed is ignored (nothing to refund yet)', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();

    const res = await ctx.webhooks.deliver(aWebhook().refunded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_early_refund').build());

    expect(res.body).toEqual({ status: 'ignored', reason: 'invoice_not_paid' });
    ctx.db.expectInvoiceStatuses(sub.id, ['pending']);
    await ctx.invariants.assertAll(sub.id);
  });

  it('a payment.failed for a voided invoice (retries already exhausted) is ignored', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();
    ctx.provider.byDefault('decline');
    for (let i = 0; i < 3; i++) await ctx.journeys.nextRetry();
    ctx.db.expectStatus(sub.id, 'canceled');

    const res = await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_after_void').build());

    expect(res.body).toEqual({ status: 'ignored', reason: 'subscription_canceled' });
    await ctx.invariants.assertAll(sub.id);
  });
});
