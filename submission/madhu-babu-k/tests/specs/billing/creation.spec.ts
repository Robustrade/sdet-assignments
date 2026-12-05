import { SEED } from '../../../src/db/seed';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const NOW = '2026-01-01T00:00:00.000Z';

describe('subscription creation – basic plan (charged at creation)', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext({ now: NOW });
  });

  it('responds 201 with an active subscription and a paid 999 USD invoice; GET returns the same', async () => {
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
    expect(await ctx.api.get(res.body.id)).toEqual({ status: 200, body: res.body });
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
});

describe('subscription creation – pro plan (14-day trial, no charge)', () => {
  it('responds 201 trialing until day 14, with no invoice, no payment and no provider call', async () => {
    const ctx = createTestContext({ now: NOW });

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
    expect(await ctx.api.get(res.body.id)).toEqual({ status: 200, body: res.body });
    expect(ctx.provider.charge).not.toHaveBeenCalled();
    expect(ctx.inspect.subscription(res.body.id)).toMatchObject({ status: 'trialing', trialEndsAt: '2026-01-15T00:00:00.000Z' });
    expect(ctx.inspect.invoicesFor(res.body.id)).toEqual([]);
    expect(ctx.inspect.paymentsForSubscription(res.body.id)).toEqual([]);
    expect(ctx.inspect.transitionsFor(res.body.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'trialing', trigger: 'create', eventId: null }),
    ]);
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
