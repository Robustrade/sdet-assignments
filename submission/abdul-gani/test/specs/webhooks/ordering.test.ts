import { aWebhookEvent } from '../../framework/builders/WebhookEventBuilder';
import { useTestEnvironment } from '../../framework/TestEnvironment';

/**
 * Out-of-order and racing delivery. Rule: a webhook can only settle a payment that is
 * still pending. Once a payment's outcome is known, later contradicting events are
 * recorded as 'stale' and change nothing.
 */
describe('Webhook ordering', () => {
  const env = useTestEnvironment();

  async function chargeAwaitingWebhook() {
    const sub = await env().given.trialingBasic();
    env().provider.willTimeout();
    await env().advanceDaysAndBill(14);
    return { sub, invoice: env().given.openInvoice(sub.id) };
  }

  it('failed arriving after succeeded (same invoice) does not regress an active subscription', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();

    await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());
    const late = await env().webhooks.deliver(aWebhookEvent().failed().forInvoice(invoice).build());

    expect(late.body).toMatchObject({ result: 'stale', detail: expect.stringContaining('paid') });
    expect(env().inspector.subscription(sub.id)).toMatchObject({ status: 'active', failed_attempts: 0 });
  });

  it('succeeded arriving after the provider already declined the same attempt is stale', async () => {
    const sub = await env().given.pastDueBasic(); // provider declined attempt 1 directly
    const invoice = env().given.openInvoice(sub.id);

    const late = await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());

    expect(late.body.result).toBe('stale');
    expect(env().inspector.subscription(sub.id)!.status).toBe('past_due');
  });

  it('once a webhook settles a timed-out charge, billing does not re-send it', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();
    const payment = env().given.lastPayment(sub.id);

    await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());
    await env().advanceDaysAndBill(1); // nothing due any more: the period was paid

    expect(env().provider.callsWithKey(payment.id)).toHaveLength(1);
    expect(env().inspector.payments(sub.id)).toHaveLength(1);
    expect(env().inspector.auditLog(sub.id).filter((a) => a.to_status === 'active')).toHaveLength(1);
  });

  it('the provider answer arriving AFTER a webhook already settled the payment is not applied again', async () => {
    const sub = await env().given.trialingBasic();
    const held = env().provider.holdNext();
    env().clock.advanceDays(14);

    const billingRun = env().api.runBilling(); // charge is in flight…
    await env().provider.waitForCalls(1);
    const invoice = env().given.openInvoice(sub.id);
    const webhook = await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build()); // …webhook wins
    held.succeed(); // …then the provider's own answer arrives
    await billingRun;

    expect(webhook.body.result).toBe('applied');
    expect(env().inspector.subscription(sub.id)!.status).toBe('active');
    expect(env().inspector.auditLog(sub.id).filter((a) => a.to_status === 'active')).toHaveLength(1);
    expect(env().inspector.notifications(sub.id)).toHaveLength(1); // one receipt, not two
  });

  it('bonus: succeeded and failed for the same invoice racing in parallel -> exactly one wins', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();

    const responses = await env().webhooks.deliverConcurrently([
      aWebhookEvent().succeeded().forInvoice(invoice).build(),
      aWebhookEvent().failed().forInvoice(invoice).build(),
    ]);

    expect(responses.map((r) => r.body.result).sort()).toEqual(['applied', 'stale']);
    const status = env().inspector.subscription(sub.id)!.status;
    expect(['active', 'past_due']).toContain(status);
    expect(env().inspector.payments(sub.id)).toHaveLength(1);
    expect(env().inspector.auditLog(sub.id)).toHaveLength(2); // CREATED + exactly one transition
  });

  it('an event for a canceled subscription is recorded as ignored', async () => {
    const { sub, invoice } = await chargeAwaitingWebhook();
    await env().api.cancelSubscription(sub.id);

    const res = await env().webhooks.deliver(aWebhookEvent().failed().forInvoice(invoice).build());

    expect(res.body.result).toBe('ignored');
    expect(env().inspector.subscription(sub.id)!.status).toBe('canceled');
    expect(env().inspector.webhookEvents()).toEqual([expect.objectContaining({ result: 'ignored' })]);
  });
});
