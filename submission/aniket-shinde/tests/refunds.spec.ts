import { beforeEach, describe, expect, it } from 'vitest';
import { WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('Refunds', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  async function activeWithPaidInvoice() {
    const id = await env.subscriptionIn('trialing');
    await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
    return id;
  }

  describe('payment.refunded webhook', () => {
    it('refunding the only paid invoice of an active subscription does not change its status', async () => {
      const id = await activeWithPaidInvoice();
      await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'));
      expect(env.db.invoice('inv_ext_1')!.status).toBe('refunded');
      expect(env.db.subscription(id)!.status).toBe('active');
      await env.invariants.assertHolds(id); // refunded still counts as a successful past payment
    });

    it('refund after cancellation is applied and the subscription stays canceled', async () => {
      const id = await activeWithPaidInvoice();
      await env.api.cancel(id);
      expect((await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'))).body.status).toBe('applied');
      expect(env.db.invoice('inv_ext_1')!.status).toBe('refunded');
      expect(env.db.auditLog(id).filter((e) => e.kind === 'transition')).toHaveLength(2); // active, canceled only
      await env.invariants.assertHolds(id);
    });

    it('a late payment.succeeded for an already refunded invoice is ignored (no re-activation, no re-pay)', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'));
      await env.api.cancel(id);
      const late = await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      expect(late.body.status).toBe('ignored');
      expect(env.db.invoice('inv_ext_1')!.status).toBe('refunded');
      expect(env.db.subscription(id)!.status).toBe('canceled');
    });

    it('a late payment.failed for a refunded invoice is ignored', async () => {
      const id = await activeWithPaidInvoice();
      await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'));
      expect((await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'))).body.status).toBe('ignored');
      expect(env.db.subscription(id)!.status).toBe('active');
    });

    it('two different refund events for the same invoice: refunded once, second ignored', async () => {
      const id = await activeWithPaidInvoice();
      await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'));
      expect((await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'))).body.status).toBe('ignored');
      expect(env.db.auditLog(id).filter((e) => e.trigger === 'REFUNDED')).toHaveLength(1);
    });

    it('refunding a failed invoice is ignored', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'));
      expect((await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'))).body.status).toBe('ignored');
      expect(env.db.invoice('inv_ext_1')!.status).toBe('failed');
    });

    it('a webhook-driven refund never calls the provider', async () => {
      const id = await activeWithPaidInvoice();
      await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'));
      expect(env.provider.callCount).toBe(0);
      expect(env.provider.refunds).toHaveLength(0);
    });
  });

  describe('money moved for a canceled subscription -> automatic refund (outbox + reconcile)', () => {
    it('cancel racing an in-flight charge: charge succeeds, invoice is refunded via the provider, subscription stays canceled', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.delayMs = 40;
      const billing = env.api.runBilling(id).then((r) => r); // supertest is lazy: .then() fires the request
      await new Promise((r) => setTimeout(r, 10));
      await env.api.cancel(id);
      expect((await billing).status).toBe(200);

      const [invoice] = env.db.invoices(id);
      expect(invoice!.status).toBe('refunded');
      expect(env.provider.refunds).toEqual([{ chargeRef: invoice!.providerRef, amount: 4900, currency: 'USD', idempotencyKey: `refund_${invoice!.id}` }]);
      expect(env.db.subscription(id)!.status).toBe('canceled');
      expect(env.db.auditLog(id).filter((e) => e.trigger === 'AUTO_REFUND')).toHaveLength(1);
      await env.invariants.assertHolds(id);
    });

    it('if the refund call fails the debt stays recorded (refund_due) and reconcile completes it with the SAME idempotency key', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.delayMs = 40;
      env.provider.willFailRefund(1);
      const billing = env.api.runBilling(id).then((r) => r);
      await new Promise((r) => setTimeout(r, 10));
      await env.api.cancel(id);
      await billing;
      expect(env.db.invoices(id)[0]!.status).toBe('refund_due');
      await env.invariants.assertHolds(id);

      const rec = await env.api.reconcile();
      expect(rec.body).toEqual({ attempted: 1, refunded: 1 });
      expect(env.db.invoices(id)[0]!.status).toBe('refunded');
      expect(env.provider.refunds).toHaveLength(2);
      expect(env.provider.refunds[0]!.idempotencyKey).toBe(env.provider.refunds[1]!.idempotencyKey);
    });

    it('reconcile with nothing owed does nothing and calls no provider', async () => {
      await env.subscriptionIn('active');
      expect((await env.api.reconcile()).body).toEqual({ attempted: 0, refunded: 0 });
      expect(env.provider.refunds).toHaveLength(0);
    });

    it('reconcile is idempotent: a second run after completion does not refund again', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.delayMs = 40;
      env.provider.willFailRefund(1);
      const billing = env.api.runBilling(id).then((r) => r);
      await new Promise((r) => setTimeout(r, 10));
      await env.api.cancel(id);
      await billing;
      await env.api.reconcile();
      const again = await env.api.reconcile();
      expect(again.body).toEqual({ attempted: 0, refunded: 0 });
      expect(env.provider.refunds).toHaveLength(2);
    });

    it('timeout -> cancel -> late payment.succeeded webhook for the SAME pending invoice is refunded, not activated', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      await env.api.runBilling(id);
      const pending = env.db.invoices(id)[0]!;
      await env.api.cancel(id);

      const res = await env.webhooks.send(Evt.paymentSucceeded(id, pending.id));
      expect(res.body.status).toBe('applied');
      expect(env.db.subscription(id)!.status).toBe('canceled');
      expect(env.db.invoice(pending.id)!.status).toBe('refunded');
      expect(env.provider.refunds).toEqual([expect.objectContaining({ chargeRef: pending.id, amount: 4900 })]); // no provider ref was ever learned
      await env.invariants.assertHolds(id);
    });

    it('timeout -> cancel -> late payment.failed webhook just closes the pending invoice (no refund)', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      await env.api.runBilling(id);
      const pending = env.db.invoices(id)[0]!;
      await env.api.cancel(id);
      await env.webhooks.send(Evt.paymentFailed(id, pending.id));
      expect(env.db.invoice(pending.id)!.status).toBe('failed');
      expect(env.provider.refunds).toHaveLength(0);
      expect(env.db.subscription(id)!.status).toBe('canceled');
    });

    it('duplicate delivery of the late success webhook refunds only once', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      await env.api.runBilling(id);
      const pending = env.db.invoices(id)[0]!;
      await env.api.cancel(id);
      const evt = Evt.paymentSucceeded(id, pending.id);
      await env.webhooks.send(evt); await env.webhooks.send(evt);
      expect(env.provider.refunds).toHaveLength(1);
    });
  });
});
