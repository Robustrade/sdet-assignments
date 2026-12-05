import request from 'supertest';
import { SEED } from '../../../src/db/seed';
import { aSubscriptionRequest, type CreateSubscriptionBuilder } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

/** Rejected requests must leave no trace: no rows anywhere and no provider call. */
function expectNothingHappened(ctx: TestContext) {
  expect(ctx.inspect.counts()).toEqual({ subscriptions: 0, invoices: 0, payments: 0, webhookEvents: 0, transitions: 0 });
  expect(ctx.provider.charge).not.toHaveBeenCalled();
}

const errorWith = (code: string) => ({ error: { code, message: expect.any(String) } });

// Validation runs before the plan matters, so one plan is enough. The basic plan is used because
// a missing check there would show up twice: as written rows and as a provider call.
describe('POST /subscriptions – 400 for missing or malformed fields', () => {
  it.each([
    ['customerId missing', (b: CreateSubscriptionBuilder) => b.without('customerId')],
    ['planId not a string', (b: CreateSubscriptionBuilder) => b.with('planId', 42)],
    ['paymentMethodId empty', (b: CreateSubscriptionBuilder) => b.with('paymentMethodId', '  ')],
  ])('%s', async (_name, change) => {
    const ctx = createTestContext();

    const res = await ctx.api.create(change(aSubscriptionRequest()).build());

    expect(res).toEqual({ status: 400, body: errorWith('INVALID_REQUEST') });
    expectNothingHappened(ctx);
  });

  it('body is not valid JSON', async () => {
    const ctx = createTestContext();

    const res = await request(ctx.app).post('/subscriptions').set('Content-Type', 'application/json').send('{"planId": ');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(errorWith('MALFORMED_JSON'));
    expectNothingHappened(ctx);
  });

  it('reports a malformed request (400) before business rules (422)', async () => {
    const ctx = createTestContext();

    const res = await ctx.api.create(aSubscriptionRequest().forPlan('nope').without('customerId').build());

    expect(res.status).toBe(400);
    expectNothingHappened(ctx);
  });
});

describe('POST /subscriptions – 422 business-rule failures', () => {
  it.each([
    ['unknown plan', 'UNKNOWN_PLAN', (b: CreateSubscriptionBuilder) => b.forPlan('enterprise')],
    ['unknown customer', 'UNKNOWN_CUSTOMER', (b: CreateSubscriptionBuilder) => b.with('customerId', 'cus_missing')],
    ['unknown payment method', 'UNKNOWN_PAYMENT_METHOD', (b: CreateSubscriptionBuilder) => b.withPaymentMethod('pm_missing')],
    ["another customer's payment method", 'PAYMENT_METHOD_NOT_OWNED', (b: CreateSubscriptionBuilder) => b.withPaymentMethod(SEED.bob.paymentMethodId)],
  ])('%s -> %s', async (_name, code, change) => {
    const ctx = createTestContext();

    const res = await ctx.api.create(change(aSubscriptionRequest()).build());

    expect(res).toEqual({ status: 422, body: errorWith(code) });
    expectNothingHappened(ctx);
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
