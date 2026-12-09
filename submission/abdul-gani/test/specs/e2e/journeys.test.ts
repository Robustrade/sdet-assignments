import { MAX_ATTEMPTS_PER_INVOICE } from '../../../src/services/BillingService';
import { plusDays } from '../../framework/assertions/expectations';
import { useTestEnvironment } from '../../framework/TestEnvironment';

/**
 * Whole customer journeys over months of (fake) time. At each step the API, the
 * stored rows and the provider calls are checked together; the invariants then
 * re-check every rule at the end.
 */
describe('End-to-end journeys', () => {
  const env = useTestEnvironment();

  it('basic: trial -> paid -> renewal -> failed renewal -> recovered -> canceled', async () => {
    const sub = await env().given.trialingBasic();
    const signup = sub.created_at;

    // Day 14: trial ends, first charge succeeds.
    await env().given.nextCharge(sub.id, 'success', 'provider');
    expect(await env().given.current(sub.id)).toMatchObject({
      status: 'active',
      current_period_start: plusDays(signup, 14),
      current_period_end: plusDays(signup, 44),
    });

    // Day 44: renewal succeeds, the period moves on, no status change.
    await env().given.nextCharge(sub.id, 'success', 'provider');
    expect(await env().given.current(sub.id)).toMatchObject({ status: 'active', current_period_end: plusDays(signup, 74) });

    // Day 74: renewal declined (by webhook after a timeout).
    await env().given.nextCharge(sub.id, 'decline', 'webhook');
    expect((await env().given.current(sub.id)).status).toBe('past_due');

    // Day 77: retry succeeds.
    await env().given.nextCharge(sub.id, 'success', 'provider');
    expect(await env().given.current(sub.id)).toMatchObject({ status: 'active', current_period_end: plusDays(signup, 104) });

    // Customer cancels; later billing dates pass with no charge.
    const callsBeforeCancel = env().provider.calls.length;
    await env().api.cancelSubscription(sub.id);
    await env().advanceDaysAndBill(60);

    expect(env().provider.calls).toHaveLength(callsBeforeCancel);
    expect(env().inspector.invoices(sub.id).map((i) => [i.kind, i.status])).toEqual([
      ['first', 'paid'],
      ['renewal', 'paid'],
      ['renewal', 'paid'],
    ]);
    expect(env().inspector.auditLog(sub.id).map((a) => a.event)).toEqual([
      'CREATED',
      'FIRST_CHARGE_SUCCEEDED',
      'RECURRING_CHARGE_FAILED',
      'RETRY_SUCCEEDED',
      'CANCEL_REQUESTED',
    ]);
    expect(env().inspector.notifications(sub.id).map((n) => n.kind)).toEqual([
      'payment_receipt',
      'payment_receipt',
      'payment_failed',
      'payment_receipt',
      'subscription_canceled',
    ]);
  });

  it('pro: active at signup -> renewal keeps failing -> canceled after the last retry, billing stops', async () => {
    const sub = await env().given.activePro();
    env().provider.alwaysDecline('card_expired');

    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_INVOICE; attempt++) {
      const s = env().inspector.subscription(sub.id)!;
      env().clock.set(new Date(s.next_charge_at!));
      await env().api.runBilling();
    }

    expect((await env().given.current(sub.id)).status).toBe('canceled');
    const renewal = env().given.lastInvoice(sub.id);
    expect(renewal).toMatchObject({ kind: 'renewal', status: 'void' });
    const renewalPayments = env().inspector.payments(sub.id).filter((p) => p.invoice_id === renewal.id);
    expect(renewalPayments.map((p) => p.status)).toEqual(Array(MAX_ATTEMPTS_PER_INVOICE).fill('failed'));
    expect(env().inspector.auditLog(sub.id).map((a) => a.to_status)).toEqual(['trialing', 'active', 'past_due', 'canceled']);

    const callsAtCancel = env().provider.calls.length;
    await env().advanceDaysAndBill(90);
    expect(env().provider.calls).toHaveLength(callsAtCancel);
  });

  it('two customers are billed independently on the same run', async () => {
    const a = await env().given.activePro();
    env().seedCustomer({ id: 'cust_002', email: 'b@example.com', paymentMethodIds: ['pm_b'] });
    const b = (await env().api.createSubscription({ customer_id: 'cust_002', plan: 'pro', payment_method_id: 'pm_b' })).body;
    env().provider.willSucceed().willDecline();

    await env().advanceDaysAndBill(30);

    const statuses = [(await env().given.current(a.id)).status, (await env().given.current(b.id)).status].sort();
    expect(statuses).toEqual(['active', 'past_due']);
    expect(env().provider.calls.slice(-2).map((c) => c.customerId).sort()).toEqual(['cust_001', 'cust_002']);
  });
});
