import { beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder as Req, } from './framework/builders';
import { WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('API contract & validation', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  describe('POST /subscriptions', () => {
    it('pro plan: 201, trialing, no charge, correct payload shape', async () => {
      const res = await env.api.createSubscription(Req.aSubscription().onPlan('pro').build());
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.stringMatching(/^sub_\d+$/), customer_id: 'cust_001', plan: 'pro', status: 'trialing',
        amount: 4900, currency: 'USD', trial_ends_at: expect.any(String), invoice_id: null, invoice_status: null,
      });
      expect(env.provider.callCount).toBe(0);
    });

    it('basic plan (no trial): 201, charged immediately with exact arguments, becomes active', async () => {
      const res = await env.api.createSubscription(Req.aSubscription().onPlan('basic').withPaymentMethod('pm_test_visa_4242').build());
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ plan: 'basic', status: 'active', amount: 1900, trial_ends_at: null, invoice_status: 'paid' });
      expect(env.provider.callCount).toBe(1);
      expect(env.provider.lastCall).toEqual({ amount: 1900, currency: 'USD', customerId: 'cust_001', paymentMethodId: 'pm_test_visa_4242', idempotencyKey: res.body.invoice_id });
    });

    it.each(['customer_id', 'plan', 'payment_method_id'] as const)('missing %s -> 400, nothing persisted, no provider call', async (field) => {
      const res = await env.api.createSubscription(Req.aSubscription().without(field).build());
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
      expect(env.db.subscriptionCount()).toBe(0);
      expect(env.provider.callCount).toBe(0);
    });

    it('wrong types -> 400', async () => {
      const res = await env.api.createSubscription(Req.aSubscription().with('plan', 42).build());
      expect(res.status).toBe(400);
    });

    it('malformed JSON body -> 400', async () => {
      const res = await env.api.createSubscription('{"customer_id": ');
      expect(res.status).toBe(400);
      expect(env.db.subscriptionCount()).toBe(0);
    });

    it('unknown plan -> 422, nothing persisted, no provider call', async () => {
      const res = await env.api.createSubscription(Req.aSubscription().onPlan('platinum').build());
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('invalid_plan');
      expect(env.db.subscriptionCount()).toBe(0);
      expect(env.provider.callCount).toBe(0);
    });

    it('prototype-pollution style plan name ("constructor") is not a plan', async () => {
      const res = await env.api.createSubscription(Req.aSubscription().onPlan('constructor').build());
      expect(res.status).toBe(422);
    });

    it('unknown customer -> 404, nothing persisted, no provider call', async () => {
      const res = await env.api.createSubscription(Req.aSubscription().forCustomer('cust_nope').onPlan('basic').build());
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('unknown_customer');
      expect(env.db.subscriptionCount()).toBe(0);
      expect(env.provider.callCount).toBe(0);
    });
  });

  describe('GET / cancel', () => {
    it('GET returns what POST returned', async () => {
      const created = await env.api.createSubscription(Req.aSubscription().build());
      const fetched = await env.api.getSubscription(created.body.id);
      expect(fetched.status).toBe(200);
      expect(fetched.body).toEqual(created.body);
    });

    it('GET unknown id -> 404', async () => {
      expect((await env.api.getSubscription('sub_999')).status).toBe(404);
    });

    it('cancel -> 200 canceled; cancelling again -> 409 and state unchanged', async () => {
      const id = await env.subscriptionIn('trialing');
      const first = await env.api.cancel(id);
      expect(first.status).toBe(200);
      expect(first.body.status).toBe('canceled');
      const second = await env.api.cancel(id);
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('invalid_transition');
      expect(env.db.subscription(id)!.status).toBe('canceled');
      expect(env.db.auditLog(id).filter((e) => e.to === 'canceled')).toHaveLength(1);
    });

    it('cancel unknown id -> 404', async () => {
      expect((await env.api.cancel('sub_999')).status).toBe(404);
    });
  });

  describe('POST /webhooks/payment-provider request handling', () => {
    let subId: string;
    beforeEach(async () => { subId = await env.subscriptionIn('trialing'); });
    const evt = () => Evt.paymentSucceeded(subId, 'inv_ext_1');

    const expectNothingChanged = () => {
      expect(env.db.subscription(subId)!.status).toBe('trialing');
      expect(env.db.invoices(subId)).toHaveLength(0);
      expect(env.db.webhookEvents()).toHaveLength(0);
      expect(env.provider.callCount).toBe(0);
    };

    it('valid signature -> 200 applied', async () => {
      const res = await env.webhooks.send(evt());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'applied' });
    });

    it('missing signature -> 401, no side effects', async () => {
      expect((await env.webhooks.sendUnsigned(evt())).status).toBe(401);
      expectNothingChanged();
    });

    it('signature from the wrong secret (forged) -> 401, no side effects', async () => {
      expect((await env.webhooks.sendForged(evt())).status).toBe(401);
      expectNothingChanged();
    });

    it('body tampered after signing (amount changed) -> 401, no side effects', async () => {
      const res = await env.webhooks.sendTampered(evt(), (raw) => raw.replace('4900', '1'));
      expect(res.status).toBe(401);
      expectNothingChanged();
    });

    it('validly signed but malformed JSON -> 400', async () => {
      expect((await env.webhooks.sendRawSigned('{not json')).status).toBe(400);
      expectNothingChanged();
    });

    it.each(['event_id', 'type', 'subscription_id', 'invoice_id', 'amount', 'currency'])('signed payload missing %s -> 400', async (field) => {
      expect((await env.webhooks.send(evt().without(field))).status).toBe(400);
      expectNothingChanged();
    });

    it('unknown event type -> 400', async () => {
      expect((await env.webhooks.send(evt().ofType('payment.exploded'))).status).toBe(400);
      expectNothingChanged();
    });

    it('unknown subscription -> 404, event not recorded', async () => {
      const res = await env.webhooks.send(Evt.paymentSucceeded('sub_999', 'inv_ext_1'));
      expect(res.status).toBe(404);
      expect(env.db.webhookEvents()).toHaveLength(0);
    });

    it('invoice belonging to another subscription -> 409, nothing changes', async () => {
      const other = await env.subscriptionIn('trialing');
      await env.webhooks.send(Evt.paymentSucceeded(other, 'inv_ext_1'));
      const res = await env.webhooks.send(Evt.paymentSucceeded(subId, 'inv_ext_1'));
      expect(res.status).toBe(409);
      expect(env.db.subscription(subId)!.status).toBe('trialing');
    });
  });
});
