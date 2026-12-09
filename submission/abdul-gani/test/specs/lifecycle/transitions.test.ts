import { MAX_ATTEMPTS_PER_INVOICE } from '../../../src/services/BillingService';
import { expectNoSideEffects } from '../../framework/assertions/expectations';
import { aWebhookEvent } from '../../framework/builders/WebhookEventBuilder';
import { CHANNELS } from '../../framework/Scenarios';
import { useTestEnvironment } from '../../framework/TestEnvironment';

/**
 * Every transition in the lifecycle diagram, end to end through the running service.
 * Charge-driven transitions run twice: once with the provider answering directly,
 * once with the outcome arriving by signed webhook (provider timed out first).
 */
describe('Lifecycle transitions', () => {
  const env = useTestEnvironment();

  const auditTail = (id: string) => env().inspector.auditLog(id).at(-1);

  describe.each(CHANNELS)('charge outcome via %s', (via) => {
    it('trialing -> active: trial ends, first charge succeeds', async () => {
      const sub = await env().given.trialingBasic();

      await env().given.nextCharge(sub.id, 'success', via);

      expect((await env().given.current(sub.id)).status).toBe('active');
      expect(env().given.lastInvoice(sub.id)).toMatchObject({ kind: 'first', status: 'paid' });
      expect(env().given.lastPayment(sub.id)).toMatchObject({ status: 'succeeded' });
      expect(auditTail(sub.id)).toMatchObject({ from_status: 'trialing', to_status: 'active', event: 'FIRST_CHARGE_SUCCEEDED', source: via === 'provider' ? 'billing' : 'webhook' });
    });

    it('trialing -> past_due: trial ends, first charge fails (not active, not canceled)', async () => {
      const sub = await env().given.trialingBasic();

      await env().given.nextCharge(sub.id, 'decline', via);

      expect((await env().given.current(sub.id)).status).toBe('past_due');
      expect(env().given.lastInvoice(sub.id)).toMatchObject({ status: 'open' });
      expect(env().inspector.payments(sub.id).map((p) => p.status)).toEqual(['failed']); // failure recorded, no success row
      expect(env().inspector.notifications(sub.id).map((n) => n.kind)).toEqual(['payment_failed']);
      expect(auditTail(sub.id)).toMatchObject({ from_status: 'trialing', to_status: 'past_due', event: 'FIRST_CHARGE_FAILED' });
    });

    it('active -> past_due: recurring charge fails', async () => {
      const sub = await env().given.activePro();

      await env().given.nextCharge(sub.id, 'decline', via);

      expect((await env().given.current(sub.id)).status).toBe('past_due');
      expect(env().given.lastInvoice(sub.id)).toMatchObject({ kind: 'renewal', status: 'open' });
      expect(auditTail(sub.id)).toMatchObject({ from_status: 'active', to_status: 'past_due', event: 'RECURRING_CHARGE_FAILED' });
    });

    it('past_due -> active: retry succeeds', async () => {
      const sub = await env().given.pastDueBasic();

      await env().given.nextCharge(sub.id, 'success', via);

      const current = await env().given.current(sub.id);
      expect(current.status).toBe('active');
      expect(env().inspector.payments(sub.id).map((p) => [p.attempt_no, p.status])).toEqual([
        [1, 'failed'],
        [2, 'succeeded'],
      ]);
      expect(env().inspector.subscription(sub.id)!.failed_attempts).toBe(0);
      expect(auditTail(sub.id)).toMatchObject({ from_status: 'past_due', to_status: 'active', event: 'RETRY_SUCCEEDED' });
    });

    it('past_due -> canceled: retries exhausted', async () => {
      const sub = await env().given.pastDueBasic(); // attempt 1 failed

      for (let attempt = 2; attempt < MAX_ATTEMPTS_PER_INVOICE; attempt++) {
        await env().given.nextCharge(sub.id, 'decline', 'provider');
        expect((await env().given.current(sub.id)).status).toBe('past_due'); // still retrying
      }
      await env().given.nextCharge(sub.id, 'decline', via); // last allowed attempt

      expect((await env().given.current(sub.id)).status).toBe('canceled');
      expect(env().inspector.payments(sub.id)).toHaveLength(MAX_ATTEMPTS_PER_INVOICE);
      expect(env().given.lastInvoice(sub.id).status).toBe('void');
      expect(env().inspector.subscription(sub.id)!.next_charge_at).toBeNull();
      expect(auditTail(sub.id)).toMatchObject({ from_status: 'past_due', to_status: 'canceled', event: 'RETRIES_EXHAUSTED' });
    });
  });

  it('active -> canceled: API cancel stops future billing', async () => {
    const sub = await env().given.activePro();

    const res = await env().api.cancelSubscription(sub.id);

    expect(res.body.status).toBe('canceled');
    expect(auditTail(sub.id)).toMatchObject({ from_status: 'active', to_status: 'canceled', event: 'CANCEL_REQUESTED', source: 'api' });
    // the next billing date passes: nothing is billed
    expect(await env().advanceDaysAndBill(31)).toBe(0);
    expect(env().provider.charge).toHaveBeenCalledTimes(1); // only the signup charge
    expect(env().inspector.invoices(sub.id)).toHaveLength(1);
  });

  it('trialing -> canceled: API cancel, the trial end never bills', async () => {
    const sub = await env().given.trialingBasic();

    await env().api.cancelSubscription(sub.id);
    await env().advanceDaysAndBill(15);

    expect((await env().given.current(sub.id)).status).toBe('canceled');
    expect(env().provider.charge).not.toHaveBeenCalled();
    expect(env().inspector.invoices(sub.id)).toHaveLength(0);
  });

  describe('invalid transitions are impossible', () => {
    it('canceled -> active: a stray payment.succeeded webhook does not reactivate', async () => {
      const sub = await env().given.trialingBasic();
      env().provider.willTimeout();
      await env().advanceDaysAndBill(14); // first charge in flight
      const invoice = env().given.openInvoice(sub.id);
      await env().api.cancelSubscription(sub.id);

      const res = await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());

      expect(res.body.result).toBe('ignored');
      expect((await env().given.current(sub.id)).status).toBe('canceled');
      expect(env().inspector.payments(sub.id).some((p) => p.status === 'succeeded')).toBe(false);
      expect(env().inspector.auditLog(sub.id).filter((a) => a.from_status === 'canceled')).toHaveLength(0);
    });

    it('canceled -> canceled: canceling twice is rejected with 409 and writes nothing', async () => {
      const sub = await env().given.activePro();
      await env().api.cancelSubscription(sub.id);

      const res = await expectNoSideEffects(env(), () => env().api.cancelSubscription(sub.id));

      expect(res.status).toBe(409);
    });

    it('past_due -> canceled by API is not in the diagram: 409, still past_due', async () => {
      const sub = await env().given.pastDueBasic();

      const res = await expectNoSideEffects(env(), () => env().api.cancelSubscription(sub.id));

      expect(res.status).toBe(409);
      expect((await env().given.current(sub.id)).status).toBe('past_due');
    });

    it('active -> past_due by a LATE payment.failed for an invoice already paid: stale, no regression', async () => {
      const sub = await env().given.trialingBasic();
      env().provider.willTimeout();
      await env().advanceDaysAndBill(14);
      const invoice = env().given.openInvoice(sub.id);

      await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());
      const late = await env().webhooks.deliver(aWebhookEvent().failed().forInvoice(invoice).build());

      expect(late.body.result).toBe('stale');
      expect((await env().given.current(sub.id)).status).toBe('active');
      expect(env().inspector.invoices(sub.id)[0]!.status).toBe('paid');
      expect(env().inspector.payments(sub.id).map((p) => p.status)).toEqual(['succeeded']);
      expect(env().inspector.notifications(sub.id).map((n) => n.kind)).toEqual(['payment_receipt']);
    });
  });
});
