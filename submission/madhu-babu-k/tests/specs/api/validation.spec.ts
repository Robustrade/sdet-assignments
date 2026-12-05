import request from 'supertest';
import { SEED } from '../../../src/db/seed';
import { aCustomer } from '../../support/builders/CustomerBuilder';
import { aSubscriptionRequest, type CreateSubscriptionBuilder } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

/** Rejected requests must leave no trace: no rows anywhere and no provider call. */
function expectNothingHappened(ctx: TestContext) {
  expect(ctx.inspect.counts()).toEqual({ subscriptions: 0, invoices: 0, payments: 0, webhookEvents: 0, transitions: 0 });
  expect(ctx.provider.charge).not.toHaveBeenCalled();
}

const errorWith = (code: string) => ({ error: { code, message: expect.any(String) } });

describe('POST /subscriptions – 400 for missing or malformed fields', () => {
  const cases: Array<[string, (b: CreateSubscriptionBuilder) => CreateSubscriptionBuilder]> = [
    ['customerId missing', (b) => b.without('customerId')],
    ['planId missing', (b) => b.without('planId')],
    ['paymentMethodId missing', (b) => b.without('paymentMethodId')],
    ['customerId not a string', (b) => b.with('customerId', 42)],
    ['planId null', (b) => b.with('planId', null)],
    ['paymentMethodId an object', (b) => b.with('paymentMethodId', { id: SEED.alice.paymentMethodId })],
    ['customerId empty', (b) => b.with('customerId', '')],
    ['planId whitespace only', (b) => b.with('planId', '   ')],
  ];

  it.each(cases)('%s', async (_name, change) => {
    const ctx = createTestContext();

    const res = await ctx.api.create(change(aSubscriptionRequest()).build());

    expect(res.status).toBe(400);
    expect(res.body).toEqual(errorWith('INVALID_REQUEST'));
    expectNothingHappened(ctx);
  });

  it.each([
    ['an array', '[]'],
    ['a string', '"basic"'],
    ['null', 'null'],
  ])('body is %s', async (_name, raw) => {
    const ctx = createTestContext();

    const res = await request(ctx.app).post('/subscriptions').set('Content-Type', 'application/json').send(raw);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(errorWith('INVALID_REQUEST'));
    expectNothingHappened(ctx);
  });

  it('body is not valid JSON', async () => {
    const ctx = createTestContext();

    const res = await request(ctx.app).post('/subscriptions').set('Content-Type', 'application/json').send('{"planId": ');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(errorWith('MALFORMED_JSON'));
    expectNothingHappened(ctx);
  });
});

describe.each(['basic', 'pro'])('POST /subscriptions – 422 business-rule failures (%s plan)', (planId) => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext();
  });

  it('unknown plan', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan(`${planId}_enterprise`).build());

    expect(res).toEqual({ status: 422, body: errorWith('UNKNOWN_PLAN') });
    expectNothingHappened(ctx);
  });

  it('plan id that only exists on Object.prototype', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('constructor').build());

    expect(res).toEqual({ status: 422, body: errorWith('UNKNOWN_PLAN') });
    expectNothingHappened(ctx);
  });

  it('unknown customer', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan(planId).with('customerId', 'cus_missing').build());

    expect(res).toEqual({ status: 422, body: errorWith('UNKNOWN_CUSTOMER') });
    expectNothingHappened(ctx);
  });

  it('unknown payment method', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan(planId).withPaymentMethod('pm_missing').build());

    expect(res).toEqual({ status: 422, body: errorWith('UNKNOWN_PAYMENT_METHOD') });
    expectNothingHappened(ctx);
  });

  it("another customer's payment method", async () => {
    const res = await ctx.api.create(
      aSubscriptionRequest().forPlan(planId).forCustomer(SEED.alice).withPaymentMethod(SEED.bob.paymentMethodId).build(),
    );

    expect(res).toEqual({ status: 422, body: errorWith('PAYMENT_METHOD_NOT_OWNED') });
    expectNothingHappened(ctx);
  });

  it('customer with no payment method at all, using someone else’s', async () => {
    const carol = aCustomer().withoutPaymentMethod().insert(ctx.db);

    const res = await ctx.api.create(
      aSubscriptionRequest().forPlan(planId).with('customerId', carol.customerId).withPaymentMethod(SEED.alice.paymentMethodId).build(),
    );

    expect(res).toEqual({ status: 422, body: errorWith('PAYMENT_METHOD_NOT_OWNED') });
    expectNothingHappened(ctx);
  });
});

describe('POST /subscriptions – check order', () => {
  it('reports a malformed request (400) before business rules (422)', async () => {
    const ctx = createTestContext();

    const res = await ctx.api.create(aSubscriptionRequest().forPlan('nope').without('customerId').build());

    expect(res.status).toBe(400);
    expectNothingHappened(ctx);
  });

  it('a rejected request does not affect the next valid one', async () => {
    const ctx = createTestContext();
    await ctx.api.create(aSubscriptionRequest().forPlan('nope').build());

    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.counts()).toMatchObject({ subscriptions: 1, invoices: 1, payments: 1 });
    expect(ctx.provider.calls).toHaveLength(1);
    expect(ctx.provider.calls[0].idempotencyKey).toBe(sub.latestInvoice!.id);
  });
});

describe('POST /subscriptions/:id/cancel – rejected', () => {
  it('cancel twice: 409 ALREADY_CANCELED, and nothing changes', async () => {
    const ctx = createTestContext({ now: '2026-01-01T00:00:00.000Z' });
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    await ctx.api.cancel(sub.id);
    ctx.clock.advance({ days: 1 });
    const rowBefore = ctx.inspect.subscription(sub.id);
    const countsBefore = ctx.inspect.counts();

    const res = await ctx.api.cancel(sub.id);

    expect(res).toEqual({ status: 409, body: errorWith('ALREADY_CANCELED') });
    expect(ctx.inspect.subscription(sub.id)).toEqual(rowBefore);
    expect(ctx.inspect.counts()).toEqual(countsBefore);
    expect(ctx.provider.calls).toHaveLength(1);
  });

  it('unknown id: 404 SUBSCRIPTION_NOT_FOUND, and nothing is written', async () => {
    const ctx = createTestContext();

    const res = await ctx.api.cancel('sub_missing');

    expect(res).toEqual({ status: 404, body: errorWith('SUBSCRIPTION_NOT_FOUND') });
    expectNothingHappened(ctx);
  });
});
