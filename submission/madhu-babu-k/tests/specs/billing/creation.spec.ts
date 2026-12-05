import { SEED } from '../../../src/db/seed';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const NOW = '2026-01-01T00:00:00.000Z';

describe('subscription creation – basic plan (charged at creation)', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext({ now: NOW });
  });

  it('responds 201 with an active subscription and a paid 999 USD invoice', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('basic').build());

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(/^sub_/),
      customerId: SEED.alice.customerId,
      planId: 'basic',
      status: 'active',
      trialEndsAt: null,
      canceledAt: null,
      latestInvoice: { id: expect.stringMatching(/^inv_/), amount: 999, currency: 'USD', status: 'paid' },
    });
  });

  it('charges the provider exactly once with amount, customer, payment method and the invoice id as idempotency key', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan('basic').build());

    expect(ctx.provider.calls).toEqual([
      {
        amount: 999,
        currency: 'USD',
        customerId: SEED.alice.customerId,
        paymentMethodId: SEED.alice.paymentMethodId,
        idempotencyKey: sub.latestInvoice!.id,
      },
    ]);
  });

  it('persists subscription, invoice, payment and audit-log rows that match the response', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan('basic').build());

    expect(ctx.inspect.subscription(sub.id)).toEqual({
      id: sub.id,
      customerId: SEED.alice.customerId,
      planId: 'basic',
      paymentMethodId: SEED.alice.paymentMethodId,
      status: 'active',
      trialEndsAt: null,
      canceledAt: null,
      lastEventAt: null,
      createdAt: NOW,
    });
    expect(ctx.inspect.invoicesFor(sub.id)).toEqual([
      { id: sub.latestInvoice!.id, subscriptionId: sub.id, amount: 999, currency: 'USD', status: 'paid', createdAt: NOW },
    ]);
    expect(ctx.inspect.paymentsForSubscription(sub.id)).toEqual([
      {
        id: expect.stringMatching(/^pay_/),
        invoiceId: sub.latestInvoice!.id,
        providerChargeId: 'ch_mock_1',
        amount: 999,
        status: 'succeeded',
        failureReason: null,
        createdAt: NOW,
      },
    ]);
    expect(ctx.inspect.transitionsFor(sub.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'active', trigger: 'create', eventId: null, at: NOW }),
    ]);
  });

  it('GET returns the same subscription as the create response', async () => {
    const created = await ctx.api.createOk(aSubscriptionRequest().forPlan('basic').build());

    const res = await ctx.api.get(created.id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(created);
  });
});

describe('subscription creation – pro plan (14-day trial, no charge)', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext({ now: NOW });
  });

  it('responds 201 trialing, trial ending 14 days later, with no invoice', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('pro').build());

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(/^sub_/),
      customerId: SEED.alice.customerId,
      planId: 'pro',
      status: 'trialing',
      trialEndsAt: '2026-01-15T00:00:00.000Z',
      canceledAt: null,
      latestInvoice: null,
    });
  });

  it('does not call the provider', async () => {
    await ctx.api.createOk(aSubscriptionRequest().forPlan('pro').build());

    expect(ctx.provider.charge).not.toHaveBeenCalled();
  });

  it('persists only the subscription and its (new) -> trialing audit row', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan('pro').build());

    expect(ctx.inspect.subscription(sub.id)).toMatchObject({
      status: 'trialing',
      planId: 'pro',
      trialEndsAt: '2026-01-15T00:00:00.000Z',
      createdAt: NOW,
    });
    expect(ctx.inspect.invoicesFor(sub.id)).toEqual([]);
    expect(ctx.inspect.paymentsForSubscription(sub.id)).toEqual([]);
    expect(ctx.inspect.transitionsFor(sub.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'trialing', trigger: 'create', eventId: null }),
    ]);
  });

  it('GET returns the same subscription as the create response', async () => {
    const created = await ctx.api.createOk(aSubscriptionRequest().forPlan('pro').build());

    expect(await ctx.api.get(created.id)).toEqual({ status: 200, body: created });
  });
});

describe('subscription creation – across customers', () => {
  it('keeps each subscription separate, with its own ids and provider call', async () => {
    const ctx = createTestContext();
    const a = await ctx.api.createOk(aSubscriptionRequest().forCustomer(SEED.alice).build());
    const b = await ctx.api.createOk(aSubscriptionRequest().forCustomer(SEED.bob).build());

    expect(a.id).not.toBe(b.id);
    expect(a.latestInvoice!.id).not.toBe(b.latestInvoice!.id);
    expect(b.customerId).toBe(SEED.bob.customerId);
    expect(ctx.provider.calls.map((c) => [c.customerId, c.paymentMethodId])).toEqual([
      [SEED.alice.customerId, SEED.alice.paymentMethodId],
      [SEED.bob.customerId, SEED.bob.paymentMethodId],
    ]);
    expect(ctx.inspect.counts()).toMatchObject({ subscriptions: 2, invoices: 2, payments: 2, transitions: 2 });
  });
});

describe('GET /subscriptions/:id', () => {
  it('responds 404 with the error shape for an unknown id', async () => {
    const res = await createTestContext().api.get('sub_missing');

    expect(res).toEqual({
      status: 404,
      body: { error: { code: 'SUBSCRIPTION_NOT_FOUND', message: expect.any(String) } },
    });
  });
});
