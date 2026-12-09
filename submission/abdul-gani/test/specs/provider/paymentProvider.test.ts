import { TIMEOUT_RECHECK_DAYS } from '../../../src/services/BillingService';
import { plusDays } from '../../framework/assertions/expectations';
import { aSubscriptionRequest } from '../../framework/builders/SubscriptionRequestBuilder';
import { aWebhookEvent } from '../../framework/builders/WebhookEventBuilder';
import { TEST_START, useTestEnvironment } from '../../framework/TestEnvironment';

/**
 * Interaction with the (mocked) payment provider: how often it is called, with what,
 * and what the service does for each answer: success, decline, timeout.
 */
describe('Payment provider interaction', () => {
  const env = useTestEnvironment();

  describe('call count and arguments', () => {
    it('exactly one call per billing attempt, each attempt with its own idempotency key', async () => {
      const sub = await env().given.pastDueBasic(); // attempt 1 declined
      await env().given.nextCharge(sub.id, 'decline', 'provider'); // attempt 2 declined
      await env().given.nextCharge(sub.id, 'success', 'provider'); // attempt 3 succeeds

      const payments = env().inspector.payments(sub.id);
      expect(payments.map((p) => p.attempt_no)).toEqual([1, 2, 3]);
      expect(env().provider.calls.map((c) => c.idempotencyKey)).toEqual(payments.map((p) => p.id));
      expect(new Set(payments.map((p) => p.id)).size).toBe(3);
    });

    it('renewal charge: exact amount, customer, payment method, invoice reference and key', async () => {
      const sub = await env().given.activePro();
      env().provider.charge.mockClear();

      await env().advanceDaysAndBill(30);

      const renewal = env().given.lastInvoice(sub.id);
      const payment = env().given.lastPayment(sub.id);
      expect(renewal).toMatchObject({ kind: 'renewal', amount: 4900, period_start: plusDays(TEST_START, 30) });
      expect(env().provider.charge).toHaveBeenCalledTimes(1);
      expect(env().provider.charge).toHaveBeenCalledWith({
        customerId: 'cust_001',
        paymentMethodId: 'pm_test_visa_4242',
        amount: 4900,
        currency: 'USD',
        idempotencyKey: payment.id,
        reference: renewal.id,
      });
    });

    it('not called for actions that need no charge', async () => {
      const sub = await env().given.trialingBasic();
      await env().api.getSubscription(sub.id);
      await env().advanceDaysAndBill(13); // trial not over yet
      await env().api.cancelSubscription(sub.id);
      await env().advanceDaysAndBill(30); // canceled: nothing due

      expect(env().provider.charge).not.toHaveBeenCalled();
    });
  });

  describe('decline', () => {
    it('records the failed attempt with the reason; no success row, no receipt', async () => {
      env().seedCustomer();
      env().provider.willDecline('insufficient_funds');

      const res = await env().api.createSubscription(aSubscriptionRequest().onPlan('pro').build());

      expect(res.body.status).toBe('past_due');
      expect(env().inspector.payments(res.body.id)).toEqual([
        expect.objectContaining({ status: 'failed', failure_reason: 'insufficient_funds', provider_payment_id: null }),
      ]);
      expect(env().inspector.notifications(res.body.id).map((n) => n.kind)).toEqual(['payment_failed']);
    });
  });

  describe('timeout (outcome unknown)', () => {
    it('changes nothing it cannot know: payment stays pending, status unchanged, re-check scheduled', async () => {
      const sub = await env().given.trialingBasic();
      env().provider.willTimeout();

      const now = env().clock.advanceDays(14);
      await env().api.runBilling();

      expect(env().inspector.subscription(sub.id)).toMatchObject({
        status: 'trialing',
        failed_attempts: 0,
        next_charge_at: plusDays(now, TIMEOUT_RECHECK_DAYS),
      });
      expect(env().inspector.payments(sub.id)).toEqual([expect.objectContaining({ status: 'pending' })]);
      expect(env().given.openInvoice(sub.id)).toBeDefined();
      expect(env().inspector.notifications(sub.id)).toHaveLength(0);
    });

    it('the re-check re-sends the SAME attempt with the SAME idempotency key', async () => {
      const sub = await env().given.trialingBasic();
      env().provider.willTimeout().willSucceed();

      await env().advanceDaysAndBill(14);
      await env().advanceDaysAndBill(TIMEOUT_RECHECK_DAYS);

      const [payment] = env().inspector.payments(sub.id);
      expect(env().inspector.payments(sub.id)).toHaveLength(1);
      expect(env().provider.callsWithKey(payment!.id)).toHaveLength(2);
      expect(payment).toMatchObject({ attempt_no: 1, status: 'succeeded' });
      expect(env().inspector.subscription(sub.id)!.status).toBe('active');
    });

    it('if the provider charged before timing out, the re-send does NOT charge again', async () => {
      const sub = await env().given.trialingBasic();
      env().provider.willTimeout({ chargedAnyway: true });

      await env().advanceDaysAndBill(14);
      await env().advanceDaysAndBill(TIMEOUT_RECHECK_DAYS);

      expect(env().provider.calls).toHaveLength(2); // asked twice…
      expect(env().provider.charges).toHaveLength(1); // …money moved once
      expect(env().inspector.subscription(sub.id)!.status).toBe('active');
      expect(env().inspector.payments(sub.id)).toHaveLength(1);
    });

    it('pro signup times out: 201 with the first charge pending, then a webhook activates it', async () => {
      env().seedCustomer();
      env().provider.willTimeout();

      const created = await env().api.createSubscription(aSubscriptionRequest().onPlan('pro').build());
      expect(created.status).toBe(201);
      expect(created.body.status).toBe('trialing'); // first charge not confirmed yet
      expect(env().given.lastPayment(created.body.id).status).toBe('pending');

      const invoice = env().given.openInvoice(created.body.id);
      await env().webhooks.deliver(aWebhookEvent().succeeded().forInvoice(invoice).build());

      expect((await env().given.current(created.body.id)).status).toBe('active');
    });
  });
});
