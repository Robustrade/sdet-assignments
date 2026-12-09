import { aWebhookEvent } from '../../framework/builders/WebhookEventBuilder';
import { useTestEnvironment } from '../../framework/TestEnvironment';

/**
 * Mandatory: duplicate delivery. The provider may resend the same event_id any number
 * of times; the effect must happen exactly once, and every delivery must be recorded.
 */
describe('Webhook idempotency (duplicate event_id)', () => {
  const env = useTestEnvironment();

  /** A trialing basic subscription whose first charge timed out: its outcome will arrive by webhook. */
  async function chargeAwaitingWebhook() {
    const sub = await env().given.trialingBasic();
    env().provider.willTimeout();
    await env().advanceDaysAndBill(14);
    return { sub, invoice: env().given.openInvoice(sub.id) };
  }

  it('payment.succeeded delivered twice: transition once, one payment update, one receipt', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();
    const event = aWebhookEvent().succeeded().forInvoice(invoice).build();

    const first = await env().webhooks.deliver(event);
    const before = env().inspector.counts();
    const second = await env().webhooks.deliver(event);

    expect(first.body.result).toBe('applied');
    expect(second.status).toBe(200); // acknowledged, so the provider stops retrying
    expect(second.body.result).toBe('duplicate');

    // the only new row is the recorded duplicate delivery
    expect(env().inspector.counts()).toEqual({ ...before, webhook_events: before.webhook_events + 1 });
    expect(env().inspector.webhookEvents(event.event_id).map((e) => e.result)).toEqual(['applied', 'duplicate']);

    expect(env().inspector.auditLog(sub.id).filter((a) => a.to_status === 'active')).toHaveLength(1);
    expect(env().inspector.payments(sub.id)).toEqual([expect.objectContaining({ status: 'succeeded' })]);
    expect(env().inspector.invoices(sub.id)).toEqual([expect.objectContaining({ status: 'paid' })]);
    expect(env().inspector.notifications(sub.id).filter((n) => n.kind === 'payment_receipt')).toHaveLength(1);
  });

  it('payment.failed delivered twice counts as ONE failed attempt (does not burn a retry)', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();
    const event = aWebhookEvent().failed().forInvoice(invoice).build();

    await env().webhooks.deliver(event);
    await env().webhooks.deliver(event);

    expect(env().inspector.subscription(sub.id)).toMatchObject({ status: 'past_due', failed_attempts: 1 });
    expect(env().inspector.payments(sub.id)).toHaveLength(1);
    expect(env().inspector.notifications(sub.id).filter((n) => n.kind === 'payment_failed')).toHaveLength(1);
  });

  it('a replayed webhook never calls the payment provider', async () => {
    const { invoice } = await chargeAwaitingWebhook();
    const callsBefore = env().provider.charge.mock.calls.length;
    const event = aWebhookEvent().succeeded().forInvoice(invoice).build();

    for (let i = 0; i < 5; i++) await env().webhooks.deliver(event);

    expect(env().provider.charge.mock.calls.length).toBe(callsBefore);
    expect(env().inspector.webhookEvents(event.event_id).map((e) => e.result)).toEqual([
      'applied', 'duplicate', 'duplicate', 'duplicate', 'duplicate',
    ]);
  });

  it('the same event_id delivered concurrently is applied exactly once', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();
    const event = aWebhookEvent().succeeded().forInvoice(invoice).build();

    const responses = await env().webhooks.deliverConcurrently([event, event, event]);

    expect(responses.map((r) => r.body.result).sort()).toEqual(['applied', 'duplicate', 'duplicate']);
    expect(env().inspector.auditLog(sub.id).filter((a) => a.event === 'FIRST_CHARGE_SUCCEEDED')).toHaveLength(1);
    expect(env().inspector.notifications(sub.id)).toHaveLength(1);
  });

  it('payment.refunded delivered twice: one refund, one notification, no state change', async () => {
    const sub = await env().given.activePro();
    const invoice = env().given.lastInvoice(sub.id);
    const event = aWebhookEvent().refunded().forInvoice(invoice).build();

    const results = [(await env().webhooks.deliver(event)).body.result, (await env().webhooks.deliver(event)).body.result];

    expect(results).toEqual(['applied', 'duplicate']);
    expect(env().inspector.payments(sub.id)[0]!.refunded_at).not.toBeNull();
    expect(env().inspector.notifications(sub.id).filter((n) => n.kind === 'refund_issued')).toHaveLength(1);
    expect((await env().given.current(sub.id)).status).toBe('active'); // refunds are not a lifecycle transition
  });

  it('a different event_id about an already-settled payment is stale, not a second effect', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();

    await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());
    const resent = await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());

    expect(resent.body.result).toBe('stale');
    expect(env().inspector.notifications(sub.id)).toHaveLength(1);
  });

  it('a delivery that fails mid-processing leaves no trace, so the redelivery is processed', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();
    const event = aWebhookEvent().succeeded().forInvoice(invoice).build();
    // simulate a crash inside processing: the notifications table refuses the insert once
    env().db.exec(`CREATE TRIGGER fail_once BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'simulated crash'); END;`);

    const crashed = await env().webhooks.deliver(event);
    expect(crashed.status).toBe(500);
    expect(env().inspector.webhookEvents(event.event_id)).toHaveLength(0); // the claim was rolled back too
    expect(env().inspector.subscription(sub.id)!.status).toBe('trialing');

    env().db.exec('DROP TRIGGER fail_once');
    const redelivered = await env().webhooks.deliver(event);

    expect(redelivered.body.result).toBe('applied');
    expect(env().inspector.subscription(sub.id)!.status).toBe('active');
  });
});
