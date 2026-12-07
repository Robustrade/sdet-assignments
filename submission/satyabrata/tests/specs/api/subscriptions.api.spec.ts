import { describe, expect, it } from 'vitest';
import { aCustomer, aSubscriptionRequest, useTestContext } from '../../support';

describe('Subscriptions API — contract & validation', () => {
  const world = useTestContext();

  describe('POST /subscriptions — success', () => {
    it('creates a basic subscription in trialing with a 14-day trial and does not charge', async () => {
      const ctx = world();
      const customer = ctx.seedCustomer();

      const res = await ctx.api.createSubscription(aSubscriptionRequest().for(customer).onPlan('basic').build());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        customer_id: customer.id,
        plan: 'basic',
        status: 'trialing',
        trial_end: '2026-01-15T00:00:00.000Z',
        canceled_at: null,
        latest_invoice: null,
      });
      ctx.providerCalls.expectNoCalls();
      await ctx.invariants.assertAll((res.body as { id: string }).id);
    });

    it('creates a pro subscription, charges it immediately and returns it active with a paid invoice', async () => {
      const ctx = world();
      const customer = ctx.seedCustomer();

      const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('pro').build());

      expect(sub).toMatchObject({
        status: 'active',
        current_period_start: '2026-01-01T00:00:00.000Z',
        current_period_end: '2026-01-31T00:00:00.000Z',
        latest_invoice: { status: 'paid', amount: 4900, currency: 'USD' },
      });
      ctx.providerCalls.expectCallCount(1);
      await ctx.invariants.assertAll(sub.id);
    });
  });

  describe('POST /subscriptions — validation failures write nothing and charge nothing', () => {
    const cases = [
      { name: 'missing customer_id', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.without('customer_id'), status: 400, error: 'validation_error' },
      { name: 'missing plan', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.without('plan'), status: 400, error: 'validation_error' },
      { name: 'missing payment_method_id', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.without('payment_method_id'), status: 400, error: 'validation_error' },
      { name: 'non-string customer_id', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.withCustomerId(42), status: 400, error: 'validation_error' },
      { name: 'unknown plan', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.onPlan('enterprise'), status: 422, error: 'unknown_plan' },
      { name: 'unknown customer', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.withCustomerId('cust_ghost'), status: 404, error: 'customer_not_found' },
      { name: 'unknown payment method', build: (b: ReturnType<typeof aSubscriptionRequest>) => b.withPaymentMethod('pm_ghost'), status: 422, error: 'invalid_payment_method' },
    ];

    it.each(cases)('$name → $status $error', async ({ build, status, error }) => {
      const ctx = world();
      const customer = ctx.seedCustomer();
      const before = ctx.db.snapshot();

      const res = await ctx.api.createSubscription(build(aSubscriptionRequest().for(customer).onPlan('pro')).build());

      expect(res.status).toBe(status);
      expect(res.body).toMatchObject({ error });
      ctx.db.expectUnchangedSince(before);
      ctx.providerCalls.expectNoCalls();
    });

    it("rejects another customer's payment method", async () => {
      const ctx = world();
      const alice = ctx.seedCustomer(aCustomer().withId('cust_alice').withCard('pm_alice'));
      ctx.seedCustomer(aCustomer().withId('cust_bob').withCard('pm_bob'));
      const before = ctx.db.snapshot();

      const res = await ctx.api.createSubscription(aSubscriptionRequest().for(alice).withPaymentMethod('pm_bob').onPlan('pro').build());

      expect(res).toEqual({ status: 422, body: { error: 'invalid_payment_method' } });
      ctx.db.expectUnchangedSince(before);
      ctx.providerCalls.expectNoCalls();
    });

    it('rejects an expired payment method', async () => {
      const ctx = world();
      const customer = ctx.seedCustomer(aCustomer().withExpiredCard('pm_expired'));
      const before = ctx.db.snapshot();

      const res = await ctx.api.createSubscription(aSubscriptionRequest().for(customer).onPlan('pro').build());

      expect(res).toEqual({ status: 422, body: { error: 'invalid_payment_method' } });
      ctx.db.expectUnchangedSince(before);
      ctx.providerCalls.expectNoCalls();
    });

    it('rejects malformed JSON with 400', async () => {
      const ctx = world();
      const before = ctx.db.snapshot();

      const res = await ctx.api.createSubscriptionRaw('{"customer_id": "cust_001", ');

      expect(res).toEqual({ status: 400, body: { error: 'malformed_json' } });
      ctx.db.expectUnchangedSince(before);
    });
  });

  describe('GET /subscriptions/:id', () => {
    it('returns the persisted subscription', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();

      const res = await ctx.api.getSubscription(sub.id);

      expect(res).toEqual({ status: 200, body: sub });
      await ctx.invariants.assertAll(sub.id);
    });

    it('returns 404 for an unknown id', async () => {
      const ctx = world();
      expect(await ctx.api.getSubscription('sub_404')).toEqual({ status: 404, body: { error: 'subscription_not_found' } });
    });
  });

  describe('POST /subscriptions/:id/cancel', () => {
    it('cancels an active subscription and records canceled_at', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.active();
      ctx.clock.advanceDays(5);

      const res = await ctx.api.cancel(sub.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'canceled', canceled_at: '2026-01-06T00:00:00.000Z' });
      await ctx.invariants.assertAll(sub.id);
    });

    it('returns 409 when canceling an already-canceled subscription, and writes nothing', async () => {
      const ctx = world();
      const { sub } = await ctx.journeys.canceled();
      const before = ctx.db.snapshot();

      const res = await ctx.api.cancel(sub.id);

      expect(res).toEqual({ status: 409, body: { error: 'invalid_transition', from: 'canceled', event: 'CANCEL_REQUESTED' } });
      ctx.db.expectUnchangedSince(before);
    });

    it('returns 404 for an unknown id', async () => {
      const ctx = world();
      expect(await ctx.api.cancel('sub_404')).toEqual({ status: 404, body: { error: 'subscription_not_found' } });
    });
  });
});
