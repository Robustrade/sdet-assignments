import { beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder as Req, WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('Subscription lifecycle (API + provider mock + DB)', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  describe('every valid transition, driven by the provider charge (billing run)', () => {
    it('trialing -> active (trial ends, first charge succeeds)', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willSucceed();
      const res = await env.api.runBilling(id);
      expect(res.body).toMatchObject({ status: 'active', outcome: 'succeeded', invoice_status: 'paid' });
      expect(env.provider.callCount).toBe(1);
      expect(env.db.invoices(id).map((i) => i.status)).toEqual(['paid']);
      await env.invariants.assertHolds(id);
    });

    it('trialing -> past_due (trial ends, first charge fails)', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willDecline();
      const res = await env.api.runBilling(id);
      expect(res.body).toMatchObject({ status: 'past_due', outcome: 'declined', invoice_status: 'failed' });
      expect(env.db.invoices(id).map((i) => i.status)).toEqual(['failed']);
      await env.invariants.assertHolds(id);
    });

    it('active -> past_due (recurring charge fails)', async () => {
      const id = await env.subscriptionIn('active');
      env.provider.willDecline();
      expect((await env.api.runBilling(id)).body.status).toBe('past_due');
      expect(env.db.invoices(id).map((i) => i.status)).toEqual(['paid', 'failed']);
      await env.invariants.assertHolds(id);
    });

    it('active -> active (recurring charge succeeds) adds a second paid invoice', async () => {
      const id = await env.subscriptionIn('active');
      env.provider.willSucceed();
      expect((await env.api.runBilling(id)).body.status).toBe('active');
      expect(env.db.invoices(id).map((i) => i.status)).toEqual(['paid', 'paid']);
    });

    it('past_due -> active (retry succeeds) and retry counter resets', async () => {
      const id = await env.subscriptionIn('past_due');
      env.provider.willDecline(); await env.api.runBilling(id);
      expect(env.db.subscription(id)!.failedRetries).toBe(1);
      env.provider.willSucceed();
      expect((await env.api.runBilling(id)).body.status).toBe('active');
      expect(env.db.subscription(id)!.failedRetries).toBe(0);
      await env.invariants.assertHolds(id);
    });

    it('past_due -> canceled (retries exhausted after 3 failed retries)', async () => {
      const id = await env.subscriptionIn('past_due');
      env.provider.willDecline(3);
      expect((await env.api.runBilling(id)).body.status).toBe('past_due');
      expect((await env.api.runBilling(id)).body.status).toBe('past_due');
      expect((await env.api.runBilling(id)).body.status).toBe('canceled');
      expect(env.provider.callCount).toBe(3);
      await env.invariants.assertHolds(id);
    });

    it('maxRetries is honoured (configurable to 1)', async () => {
      const e = TestEnvironment.create({ maxRetries: 1 });
      const id = await e.subscriptionIn('past_due');
      e.provider.willDecline();
      expect((await e.api.runBilling(id)).body.status).toBe('canceled');
    });
  });

  describe('every valid transition, driven by the API', () => {
    it.each(['trialing', 'active'] as const)('%s -> canceled via POST cancel', async (from) => {
      const id = await env.subscriptionIn(from);
      const res = await env.api.cancel(id);
      expect(res.body.status).toBe('canceled');
      expect(env.db.subscription(id)!.status).toBe('canceled');
      expect(env.provider.callCount).toBe(0); // cancelling never charges
      await env.invariants.assertHolds(id);
    });
  });

  describe('every valid transition, driven by webhooks', () => {
    it('trialing -> active on payment.succeeded', async () => {
      const id = await env.subscriptionIn('trialing');
      expect((await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'))).body.status).toBe('applied');
      expect(env.db.subscription(id)!.status).toBe('active');
      expect(env.db.invoice('inv_ext_1')).toMatchObject({ status: 'paid', amount: 4900, subscriptionId: id });
      await env.invariants.assertHolds(id);
    });

    it('trialing -> past_due on payment.failed', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'));
      expect(env.db.subscription(id)!.status).toBe('past_due');
      expect(env.db.invoice('inv_ext_1')!.status).toBe('failed');
      expect(env.db.invoices(id).some((i) => i.status === 'paid')).toBe(false); // no invalid success record
    });

    it('active -> past_due on payment.failed for a NEW invoice', async () => {
      const id = await env.subscriptionIn('active');
      await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_9'));
      expect(env.db.subscription(id)!.status).toBe('past_due');
    });

    it('past_due -> active on payment.succeeded', async () => {
      const id = await env.subscriptionIn('past_due');
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_2'));
      expect(env.db.subscription(id)!.status).toBe('active');
      await env.invariants.assertHolds(id);
    });

    it('past_due -> canceled when failed webhooks exhaust retries', async () => {
      const id = await env.subscriptionIn('past_due');
      for (const n of [1, 2, 3]) await env.webhooks.send(Evt.paymentFailed(id, `inv_ext_${n}`));
      expect(env.db.subscription(id)!.status).toBe('canceled');
      await env.invariants.assertHolds(id);
    });

    it('payment.refunded marks the invoice refunded without changing subscription status', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      const res = await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_1'));
      expect(res.body.status).toBe('applied');
      expect(env.db.invoice('inv_ext_1')!.status).toBe('refunded');
      expect(env.db.subscription(id)!.status).toBe('active');
      await env.invariants.assertHolds(id);
    });

    it('payment.refunded for an unpaid or unknown invoice is ignored', async () => {
      const id = await env.subscriptionIn('trialing');
      expect((await env.webhooks.send(Evt.paymentRefunded(id, 'inv_ext_404'))).body.status).toBe('ignored');
      expect(env.db.invoices(id)).toHaveLength(0);
    });
  });

  describe('invalid transitions are impossible', () => {
    it('canceled -> active via a stray payment.succeeded webhook is ignored and persists nothing', async () => {
      const id = await env.subscriptionIn('canceled');
      const res = await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ignored');
      expect(env.db.subscription(id)!.status).toBe('canceled');
      expect(env.db.invoices(id)).toHaveLength(0);
      expect(env.db.webhookEvent(Evt.paymentSucceeded(id, 'x').eventId)).toBeUndefined();
      await env.invariants.assertHolds(id);
    });

    it('canceled stays canceled whatever webhooks arrive afterwards', async () => {
      const id = await env.subscriptionIn('canceled');
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_2'));
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_3'));
      expect(env.db.subscription(id)!.status).toBe('canceled');
      expect(env.db.auditLog(id).filter((e) => e.kind === 'transition')).toHaveLength(1);
      await env.invariants.assertHolds(id);
    });

    it('billing run on a canceled subscription -> 409 and no provider call', async () => {
      const id = await env.subscriptionIn('canceled');
      const res = await env.api.runBilling(id);
      expect(res.status).toBe(409);
      expect(env.provider.callCount).toBe(0);
    });

    it('cancel from past_due is not in the lifecycle -> 409, still past_due', async () => {
      const id = await env.subscriptionIn('past_due');
      expect((await env.api.cancel(id)).status).toBe(409);
      expect(env.db.subscription(id)!.status).toBe('past_due');
    });

    it('payment.failed arriving AFTER payment.succeeded for the same invoice does not regress active', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      const late = await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'));
      expect(late.body.status).toBe('ignored');
      expect(env.db.subscription(id)!.status).toBe('active');
      expect(env.db.invoice('inv_ext_1')!.status).toBe('paid');
      await env.invariants.assertHolds(id);
    });

    it('out-of-order: failed then succeeded for the same invoice recovers to active (provider is source of truth)', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'));
      await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
      expect(env.db.subscription(id)!.status).toBe('active');
      await env.invariants.assertHolds(id);
    });
  });

  describe('plan rules are applied consistently', () => {
    it('pro: 14 day trial, 4900 at creation AND in the billing charge', async () => {
      const created = await env.api.createSubscription(Req.aSubscription().onPlan('pro').build());
      const sub = env.db.subscription(created.body.id)!;
      expect(Date.parse(sub.trialEndsAt!) - Date.parse(sub.createdAt)).toBe(14 * 86_400_000);
      await env.api.runBilling(created.body.id);
      expect(env.provider.lastCall!.amount).toBe(4900);
      expect(env.db.invoices(created.body.id)[0]!.amount).toBe(4900);
    });

    it('basic: no trial, 1900 charged at creation and again on renewal', async () => {
      const created = await env.api.createSubscription(Req.aSubscription().onPlan('basic').build());
      await env.api.runBilling(created.body.id);
      expect(env.provider.calls.map((c) => c.amount)).toEqual([1900, 1900]);
      expect(env.db.subscription(created.body.id)!.trialEndsAt).toBeNull();
    });

    it('basic plan whose first charge is declined starts past_due', async () => {
      env.provider.willDecline();
      const res = await env.api.createSubscription(Req.aSubscription().onPlan('basic').build());
      expect(res.body).toMatchObject({ status: 'past_due', invoice_status: 'failed' });
      await env.invariants.assertHolds(res.body.id);
    });
  });
});
