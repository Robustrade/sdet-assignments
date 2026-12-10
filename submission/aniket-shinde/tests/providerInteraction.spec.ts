import { beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder as Req, WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('Mocked payment provider interaction', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('exactly one call per genuine billing attempt, with exact arguments', async () => {
    const id = await env.subscriptionIn('trialing');
    await env.api.runBilling(id);
    const invoice = env.db.invoices(id)[0]!;
    expect(env.provider.callCount).toBe(1);
    expect(env.provider.calls[0]).toEqual({ amount: 4900, currency: 'USD', customerId: 'cust_001', paymentMethodId: 'pm_test_visa_4242', idempotencyKey: invoice.id });
  });

  it('uses the customer and payment method supplied at creation', async () => {
    const created = await env.api.createSubscription(Req.aSubscription().onPlan('basic').forCustomer('cust_002').withPaymentMethod('pm_test_mc_5555').build());
    expect(env.provider.lastCall).toMatchObject({ customerId: 'cust_002', paymentMethodId: 'pm_test_mc_5555', amount: 1900 });
    expect(created.status).toBe(201);
  });

  it('every attempt gets a unique idempotency key (invoice id)', async () => {
    const id = await env.subscriptionIn('active');
    await env.api.runBilling(id); await env.api.runBilling(id);
    const keys = env.provider.calls.map((c) => c.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  describe('provider is NOT called when no charge is needed', () => {
    it('rejected creation (validation, bad plan, unknown customer)', async () => {
      await env.api.createSubscription(Req.aSubscription().onPlan('nope').build());
      await env.api.createSubscription(Req.aSubscription().without('plan').build());
      await env.api.createSubscription(Req.aSubscription().forCustomer('ghost').build());
      expect(env.provider.callCount).toBe(0);
    });
    it('pro creation (trial), cancel, GET', async () => {
      const id = await env.subscriptionIn('trialing');
      await env.api.getSubscription(id); await env.api.cancel(id);
      expect(env.provider.callCount).toBe(0);
    });
    it('webhooks, replayed or not', async () => {
      const id = await env.subscriptionIn('trialing');
      const evt = Evt.paymentSucceeded(id, 'inv_ext_1');
      await env.webhooks.send(evt); await env.webhooks.send(evt);
      expect(env.provider.callCount).toBe(0);
    });
  });

  describe('behaviour under provider success / decline / timeout', () => {
    it('success -> invoice paid, providerRef stored, active', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willSucceed();
      await env.api.runBilling(id);
      expect(env.db.invoices(id)[0]).toMatchObject({ status: 'paid', providerRef: expect.stringMatching(/^ch_/) });
    });

    it('decline -> invoice failed, past_due, never active', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willDecline();
      await env.api.runBilling(id);
      expect(env.db.subscription(id)!.status).toBe('past_due');
      expect(env.db.invoices(id).some((i) => i.status === 'paid')).toBe(false);
    });

    it('timeout -> outcome unknown: stays trialing, invoice pending, request still answered 200', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      const res = await env.api.runBilling(id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'trialing', outcome: 'timeout', invoice_status: 'pending' });
      await env.invariants.assertHolds(id);
    });

    it('timeout then immediate re-run is refused (409) so the customer is never double charged', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      await env.api.runBilling(id);
      const again = await env.api.runBilling(id);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('charge_in_flight');
      expect(env.provider.callCount).toBe(1);
    });

    it('timeout resolved later by a payment.succeeded webhook for the SAME invoice -> active, still one invoice', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      await env.api.runBilling(id);
      const pending = env.db.invoices(id)[0]!;
      await env.webhooks.send(Evt.paymentSucceeded(id, pending.id));
      expect(env.db.subscription(id)!.status).toBe('active');
      expect(env.db.invoices(id)).toEqual([expect.objectContaining({ id: pending.id, status: 'paid' })]);
      expect(env.provider.callCount).toBe(1);
      await env.invariants.assertHolds(id);
    });

    it('timeout resolved later by a payment.failed webhook -> past_due', async () => {
      const id = await env.subscriptionIn('trialing');
      env.provider.willTimeout();
      await env.api.runBilling(id);
      await env.webhooks.send(Evt.paymentFailed(id, env.db.invoices(id)[0]!.id));
      expect(env.db.subscription(id)!.status).toBe('past_due');
      expect(env.db.invoices(id)[0]!.status).toBe('failed');
    });

    it('timeout on basic-plan creation: subscription created, stays trialing, charge unresolved', async () => {
      env.provider.willTimeout();
      const res = await env.api.createSubscription(Req.aSubscription().onPlan('basic').build());
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'trialing', invoice_status: 'pending' });
      expect(env.provider.callCount).toBe(1);
    });
  });

  it('BONUS: two concurrent billing runs produce exactly one provider charge', async () => {
    const id = await env.subscriptionIn('trialing');
    env.provider.delayMs = 30;
    const [a, b] = await Promise.all([env.api.runBilling(id), env.api.runBilling(id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(env.provider.callCount).toBe(1);
    expect(env.db.invoices(id)).toHaveLength(1);
    await env.invariants.assertHolds(id);
  });

  it('BONUS: cancel racing an in-flight charge leaves the subscription canceled and the billing call does not blow up', async () => {
    const id = await env.subscriptionIn('trialing');
    env.provider.delayMs = 40;
    const billing = env.api.runBilling(id).then((r) => r); // supertest is lazy: .then() actually fires the request
    await new Promise((r) => setTimeout(r, 10));
    expect((await env.api.cancel(id)).body.status).toBe('canceled');
    const res = await billing;
    expect(res.status).toBe(200);
    expect(env.db.subscription(id)!.status).toBe('canceled');
    expect(env.db.invoices(id).some((i) => i.status === 'paid')).toBe(false);
    expect(env.db.invoices(id)[0]!.status).toBe('refunded'); // money that moved after cancellation is refunded (see refunds.spec.ts)
    await env.invariants.assertHolds(id);
  });
});
