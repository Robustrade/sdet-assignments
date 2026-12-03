import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aCustomer, aPaymentSucceededEvent, aSubscriptionRequest } from '../support/builders';
import { TestEnvironment } from '../support/TestEnvironment';

let env: TestEnvironment;
beforeEach(() => (env = TestEnvironment.create()));
afterEach(() => env.close());

describe('POST /subscriptions', () => {
  it('creates a pro subscription in trial with the documented response shape', async () => {
    const customer = env.seedCustomer(aCustomer());

    const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('pro').build());

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(/^sub_/),
      customer_id: customer.id,
      plan: 'pro',
      status: 'trialing',
      trial_ends_at: '2026-01-15T09:00:00.000Z',
      next_billing_at: '2026-01-15T09:00:00.000Z',
      canceled_at: null,
      created_at: '2026-01-01T09:00:00.000Z',
    });
  });

  it('creates a basic subscription as active after the upfront charge', async () => {
    const customer = env.seedCustomer(aCustomer());

    const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('basic').build());

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('active');
    expect(res.body.trial_ends_at).toBeNull();
  });

  describe('validation failures – nothing persisted, provider never called', () => {
    it.each(['customer_id', 'plan', 'payment_method_id'] as const)('missing %s → 400', async (field) => {
      const customer = env.seedCustomer(aCustomer());

      const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).without(field).build());

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.fields).toContainEqual(expect.objectContaining({ field }));
      env.verify.nothingPersisted();
      env.verify.providerNotCalled();
    });

    it('wrong type for plan → 400', async () => {
      const customer = env.seedCustomer(aCustomer());
      const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).with('plan', 42).build());
      expect(res.status).toBe(400);
      env.verify.nothingPersisted();
    });

    it('unknown plan → 400 UNKNOWN_PLAN', async () => {
      const customer = env.seedCustomer(aCustomer());

      const res = await env.api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('platinum').build());

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('UNKNOWN_PLAN');
      env.verify.nothingPersisted();
      env.verify.providerNotCalled();
    });

    it('unknown customer → 422 UNKNOWN_CUSTOMER', async () => {
      const res = await env.api.createSubscription(
        aSubscriptionRequest().withCustomerId('cust_ghost').withPaymentMethod('pm_x').onPlan('basic').build(),
      );

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('UNKNOWN_CUSTOMER');
      env.verify.nothingPersisted();
      env.verify.providerNotCalled();
    });

    it("someone else's payment method → 422 INVALID_PAYMENT_METHOD", async () => {
      const alice = env.seedCustomer(aCustomer().withPaymentMethod('pm_alice'));
      env.seedCustomer(aCustomer().withPaymentMethod('pm_bob'));

      const res = await env.api.createSubscription(
        aSubscriptionRequest().forCustomer(alice).withPaymentMethod('pm_bob').onPlan('basic').build(),
      );

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('INVALID_PAYMENT_METHOD');
      env.verify.nothingPersisted();
      env.verify.providerNotCalled();
    });

    it('malformed JSON body → 400', async () => {
      const res = await env.api.postRawSubscription('{"plan": "pro",');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MALFORMED_PAYLOAD');
      env.verify.nothingPersisted();
    });
  });
});

describe('GET /subscriptions/:id', () => {
  it('returns the subscription', async () => {
    const { subscription } = await env.given.trialingSubscription();
    const res = await env.api.getSubscription(subscription.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(subscription);
  });

  it('404 for an unknown id', async () => {
    const res = await env.api.getSubscription('sub_does_not_exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('POST /subscriptions/:id/cancel', () => {
  it('cancels and returns canceled_at', async () => {
    const { subscription } = await env.given.trialingSubscription();

    const res = await env.api.cancelSubscription(subscription.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('canceled');
    expect(res.body.canceled_at).toBe(env.clock.now().toISOString());
  });

  it('canceling twice → 409 and only one cancel in the audit log', async () => {
    const { subscription } = await env.given.canceledSubscription();

    const res = await env.api.cancelSubscription(subscription.id);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
    expect(env.verify.auditTrail(subscription.id).filter((t) => t.endsWith('->canceled'))).toHaveLength(1);
  });

  it('404 for an unknown id', async () => {
    const res = await env.api.cancelSubscription('sub_nope');
    expect(res.status).toBe(404);
  });
});

// HTTP-level handling only. Business rules for webhooks live in webhooks.spec.ts.
describe('POST /webhooks/payment-provider – request handling', () => {
  const validEvent = async () => {
    const { invoice } = await env.given.subscriptionAwaitingWebhook();
    return aPaymentSucceededEvent().forInvoice(invoice).build();
  };

  it('accepts a correctly signed event', async () => {
    const res = await env.webhooks.deliver(await validEvent());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ result: 'applied' });
  });

  it.each([
    ['missing signature', (e: object) => env.webhooks.deliverUnsigned(e)],
    ['signature from the wrong secret', (e: object) => env.webhooks.deliverWithForgedSignature(e)],
    ['body changed after signing', (e: object) => env.webhooks.deliverTampered(e, (x) => ({ ...x, amount: 1 }))],
  ])('rejects %s with 401 and records nothing', async (_name, send) => {
    const event = await validEvent();

    const res = await send(event);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect(env.repos.webhookEvents.listAll()).toHaveLength(0);
    expect(env.verify.invoiceStatuses(event.subscription_id as string)).toEqual(['pending']);
  });

  it('rejects a signed but non-JSON body with 400', async () => {
    const res = await env.webhooks.deliverRaw('{"event_id": "evt_1", ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MALFORMED_PAYLOAD');
    expect(env.repos.webhookEvents.listAll()).toHaveLength(0);
  });

  it.each([
    ['no event_id', (b: any) => b.without('event_id')],
    ['negative amount', (b: any) => b.withAmount(-10)],
    ['amount as string', (b: any) => b.withAmount('4900')],
  ])('rejects a schema-invalid payload (%s) with 400', async (_name, mutate) => {
    const res = await env.webhooks.deliver(mutate(aPaymentSucceededEvent()).build());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(env.repos.webhookEvents.listAll()).toHaveLength(0);
  });

  it('rejects an unknown event type with 400', async () => {
    const res = await env.webhooks.deliver({ ...aPaymentSucceededEvent().build(), type: 'payment.disputed' });
    expect(res.status).toBe(400);
  });
});
