import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook } from '../../support/builders/WebhookEventBuilder';
import { createTestContext, type TestContext } from '../../support/context';

/** A basic subscription whose creation charge timed out: past_due with a pending invoice (A6). */
async function pendingSubscription(ctx: TestContext) {
  ctx.provider.willTimeout();
  const sub = await ctx.api.createOk(aSubscriptionRequest().build());
  return { subId: sub.id, invoiceId: sub.latestInvoice!.id, chargeId: 'ch_webhook' };
}

/** A basic subscription that was charged successfully: active with a paid invoice and charge ch_mock_1. */
async function paidSubscription(ctx: TestContext) {
  const sub = await ctx.api.createOk(aSubscriptionRequest().build());
  return { subId: sub.id, invoiceId: sub.latestInvoice!.id, chargeId: 'ch_mock_1' };
}

describe('webhook events – first delivery is applied in one transaction', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext();
  });

  it('payment.succeeded on a pending invoice: invoice paid, payment recorded, past_due -> active', async () => {
    const { subId, invoiceId } = await pendingSubscription(ctx);
    const event = aWebhook().succeeded().forInvoice(invoiceId).withChargeId('ch_late').build();

    const res = await ctx.webhooks.send(event);

    expect(res).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual([
      expect.objectContaining({ invoiceId, providerChargeId: 'ch_late', amount: 999, status: 'succeeded', failureReason: null }),
    ]);
    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
    expect(ctx.inspect.transitionsFor(subId).at(-1)).toMatchObject({
      fromStatus: 'past_due',
      toStatus: 'active',
      trigger: 'payment.succeeded',
      eventId: event.id,
    });
    expect(ctx.inspect.webhookEvent(event.id)).toMatchObject({ type: 'payment.succeeded', outcome: 'applied', payload: JSON.stringify(event) });
  });

  it('payment.failed on a pending invoice: invoice failed, failed payment with reason, stays past_due', async () => {
    const { subId, invoiceId } = await pendingSubscription(ctx);

    const res = await ctx.webhooks.send(aWebhook().failed('expired_card').forInvoice(invoiceId).build());

    expect(res.body.outcome).toBe('applied');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['failed']);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual([
      expect.objectContaining({ status: 'failed', failureReason: 'expired_card' }),
    ]);
    expect(ctx.inspect.subscription(subId)?.status).toBe('past_due');
    expect(ctx.inspect.transitionsFor(subId)).toHaveLength(1);
  });

  it('payment.refunded on a paid invoice: invoice and payment refunded, lifecycle unchanged (A7)', async () => {
    const { subId, invoiceId, chargeId } = await paidSubscription(ctx);

    const res = await ctx.webhooks.send(aWebhook().refunded().forInvoice(invoiceId).withChargeId(chargeId).build());

    expect(res.body.outcome).toBe('applied');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['refunded']);
    expect(ctx.inspect.paymentsForSubscription(subId).map((p) => p.status)).toEqual(['refunded']);
    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
    expect(ctx.inspect.transitionsFor(subId)).toHaveLength(1);
  });

  it('never calls the provider', async () => {
    const { invoiceId } = await pendingSubscription(ctx);

    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).build());

    expect(ctx.provider.calls).toHaveLength(1);
  });
});

describe('webhook events – recorded but ignored', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext();
  });

  it('unknown invoice: outcome ignored, event recorded, nothing else written', async () => {
    const before = ctx.inspect.counts();
    const event = aWebhook().succeeded().forInvoice('inv_missing').build();

    const res = await ctx.webhooks.send(event);

    expect(res.body.outcome).toBe('ignored');
    expect(ctx.inspect.webhookEvent(event.id)?.outcome).toBe('ignored');
    expect(ctx.inspect.counts()).toEqual({ ...before, webhookEvents: 1 });
  });

  it('a second payment.succeeded (new event id) for an already paid invoice adds no second payment', async () => {
    const { subId, invoiceId } = await paidSubscription(ctx);

    const res = await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).withChargeId('ch_other').build());

    expect(res.body.outcome).toBe('ignored');
    expect(ctx.inspect.paymentsForSubscription(subId)).toHaveLength(1);
    expect(ctx.inspect.transitionsFor(subId)).toHaveLength(1);
  });

  it('payment.failed for an already paid invoice cannot regress active', async () => {
    const { subId, invoiceId } = await paidSubscription(ctx);

    const res = await ctx.webhooks.send(aWebhook().failed().forInvoice(invoiceId).build());

    expect(res.body.outcome).toBe('ignored');
    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
    expect(ctx.inspect.paymentsForSubscription(subId).map((p) => p.status)).toEqual(['succeeded']);
  });

  it('payment.refunded for a charge that is not on the invoice changes nothing', async () => {
    const { subId, invoiceId } = await paidSubscription(ctx);

    const res = await ctx.webhooks.send(aWebhook().refunded().forInvoice(invoiceId).withChargeId('ch_unknown').build());

    expect(res.body.outcome).toBe('ignored');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
    expect(ctx.inspect.paymentsForSubscription(subId).map((p) => p.status)).toEqual(['succeeded']);
  });
});

describe('webhook idempotency – the same event_id delivered more than once', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext();
  });

  it('twice: second response is duplicate; one transition, one payment, no provider calls', async () => {
    const { subId, invoiceId } = await pendingSubscription(ctx);
    const event = aWebhook().succeeded().forInvoice(invoiceId).build();

    const first = await ctx.webhooks.send(event);
    const second = await ctx.webhooks.send(event);

    expect([first.body.outcome, second.body.outcome]).toEqual(['applied', 'duplicate']);
    expect(second.status).toBe(200);
    expect(ctx.inspect.transitionsFor(subId).filter((t) => t.eventId === event.id)).toHaveLength(1);
    expect(ctx.inspect.paymentsForSubscription(subId)).toHaveLength(1);
    expect(ctx.inspect.counts().webhookEvents).toBe(1);
    expect(ctx.provider.calls).toHaveLength(1);
  });

  it.each([
    ['payment.succeeded', pendingSubscription, () => aWebhook().succeeded()],
    ['payment.failed', pendingSubscription, () => aWebhook().failed()],
    ['payment.refunded', paidSubscription, () => aWebhook().refunded()],
  ])('N = 5 sequential deliveries of %s change state once', async (_type, arrange, webhook) => {
    const { subId, invoiceId, chargeId } = await arrange(ctx);
    const event = webhook().forInvoice(invoiceId).withChargeId(chargeId).build();
    const snapshot = () => ({
      sub: ctx.inspect.subscription(subId),
      invoices: ctx.inspect.invoicesFor(subId),
      payments: ctx.inspect.paymentsForSubscription(subId),
      transitions: ctx.inspect.transitionsFor(subId),
    });

    expect((await ctx.webhooks.send(event)).body.outcome).toBe('applied');
    const afterFirst = snapshot();
    for (let i = 0; i < 4; i++) {
      expect((await ctx.webhooks.send(event)).body.outcome).toBe('duplicate');
    }

    expect(snapshot()).toEqual(afterFirst);
    expect(ctx.inspect.counts().webhookEvents).toBe(1);
  });

  it('N = 5 parallel deliveries: exactly one applied', async () => {
    const { subId, invoiceId } = await pendingSubscription(ctx);
    const event = aWebhook().succeeded().forInvoice(invoiceId).build();

    const results = await Promise.all(Array.from({ length: 5 }, () => ctx.webhooks.send(event)));

    expect(results.map((r) => r.body.outcome).sort()).toEqual(['applied', 'duplicate', 'duplicate', 'duplicate', 'duplicate']);
    expect(ctx.inspect.paymentsForSubscription(subId)).toHaveLength(1);
    expect(ctx.inspect.transitionsFor(subId)).toHaveLength(2);
  });

  it('a redelivery with the same id but a different payload is still a duplicate and is not applied', async () => {
    const { subId, invoiceId } = await pendingSubscription(ctx);
    const original = aWebhook().succeeded().forInvoice(invoiceId).build();
    await ctx.webhooks.send(original);

    const res = await ctx.webhooks.send({ ...original, type: 'payment.failed', data: { ...original.data, failure_reason: 'x' } });

    expect(res.body.outcome).toBe('duplicate');
    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
    expect(ctx.inspect.webhookEvent(original.id)).toMatchObject({ type: 'payment.succeeded', outcome: 'applied' });
  });

  it('a duplicate of an ignored event is reported as duplicate', async () => {
    const event = aWebhook().forInvoice('inv_missing').build();
    await ctx.webhooks.send(event);

    expect((await ctx.webhooks.send(event)).body.outcome).toBe('duplicate');
  });
});

describe('webhook transaction – a failing side effect rolls everything back', () => {
  it('leaves no event row, so a redelivery of the same event can still be applied', async () => {
    const ctx = createTestContext();
    const { subId, invoiceId } = await pendingSubscription(ctx);
    const event = aWebhook().succeeded().forInvoice(invoiceId).build();
    // Fault injection: make the payment insert fail inside the webhook transaction.
    ctx.db.exec(`CREATE TRIGGER fail_payments BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT, 'injected'); END;`);

    const failed = await ctx.webhooks.send(event);

    expect(failed.status).toBe(500);
    expect(ctx.inspect.webhookEvent(event.id)).toBeUndefined();
    expect(ctx.inspect.subscription(subId)?.status).toBe('past_due');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['pending']);
    expect(ctx.inspect.transitionsFor(subId)).toHaveLength(1);

    ctx.db.exec('DROP TRIGGER fail_payments');
    const redelivered = await ctx.webhooks.send(event);

    expect(redelivered.body.outcome).toBe('applied');
    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
  });
});
