import { expectNoSideEffects, plusDays } from '../../framework/assertions/expectations';
import { aCustomer } from '../../framework/builders/CustomerBuilder';
import { aSubscriptionRequest } from '../../framework/builders/SubscriptionRequestBuilder';
import { TEST_START, useTestEnvironment } from '../../framework/TestEnvironment';

describe('Subscriptions API', () => {
  const env = useTestEnvironment();

  describe('POST /subscriptions: success', () => {
    it('basic plan: 201, starts trialing for 14 days, provider not called, DB row matches the response', async () => {
      const customer = env().seedCustomer();

      const res = await env().api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('basic').build());

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.stringMatching(/^sub_/),
        customer_id: customer.id,
        plan: 'basic',
        status: 'trialing',
        price: { amount: 999, currency: 'USD' },
        trial_ends_at: plusDays(TEST_START, 14),
        current_period_start: null,
        current_period_end: null,
        canceled_at: null,
        created_at: TEST_START.toISOString(),
        updated_at: TEST_START.toISOString(),
      });
      expect(env().provider.charge).not.toHaveBeenCalled();

      const row = env().inspector.subscription(res.body.id)!;
      expect(row).toMatchObject({ status: 'trialing', plan: 'basic', price_amount: 999, next_charge_at: plusDays(TEST_START, 14) });
      expect(env().inspector.invoices(res.body.id)).toHaveLength(0);
      expect(env().inspector.auditLog(res.body.id)).toEqual([
        expect.objectContaining({ from_status: null, to_status: 'trialing', event: 'CREATED', source: 'api' }),
      ]);
    });

    it('pro plan: charged at signup with exact arguments, 201 active, invoice paid and receipt written', async () => {
      const customer = env().seedCustomer();

      const res = await env().api.createSubscription(aSubscriptionRequest().forCustomer(customer).onPlan('pro').build());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'active',
        plan: 'pro',
        price: { amount: 4900, currency: 'USD' },
        trial_ends_at: null,
        current_period_start: TEST_START.toISOString(),
        current_period_end: plusDays(TEST_START, 30),
      });

      const [invoice] = env().inspector.invoices(res.body.id);
      const [payment] = env().inspector.payments(res.body.id);
      expect(invoice).toMatchObject({ kind: 'first', status: 'paid', amount: 4900 });
      expect(payment).toMatchObject({ status: 'succeeded', attempt_no: 1, invoice_id: invoice!.id });

      expect(env().provider.charge).toHaveBeenCalledTimes(1);
      expect(env().provider.charge).toHaveBeenCalledWith({
        customerId: customer.id,
        paymentMethodId: 'pm_test_visa_4242',
        amount: 4900,
        currency: 'USD',
        idempotencyKey: payment!.id,
        reference: invoice!.id,
      });
      expect(env().inspector.notifications(res.body.id)).toEqual([
        expect.objectContaining({ kind: 'payment_receipt', reference: payment!.id }),
      ]);
    });
  });

  describe('POST /subscriptions: validation (400 shape, 422 business rules), always without side effects', () => {
    beforeEach(() => {
      env().seedCustomer();
      env().seedCustomer(aCustomer().withId('cust_other').withPaymentMethods('pm_other_card').build());
    });

    it.each(['customer_id', 'plan', 'payment_method_id'])('missing %s -> 400 validation_error', async (field) => {
      const res = await expectNoSideEffects(env(), () =>
        env().api.createSubscription(aSubscriptionRequest().without(field).build()),
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
      expect(res.body.error.details).toEqual([`${field} is required and must be a non-empty string`]);
    });

    it.each([
      ['plan', 42],
      ['customer_id', ''],
      ['payment_method_id', null],
    ])('%s = %p -> 400 validation_error', async (field, value) => {
      const res = await expectNoSideEffects(env(), () =>
        env().api.createSubscription(aSubscriptionRequest().with(field, value).build()),
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    });

    it('body that is not JSON -> 400 malformed_json', async () => {
      const res = await expectNoSideEffects(env(), () => env().api.createSubscriptionRaw('{"plan": "basic",'));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('malformed_json');
    });

    // Uses the pro plan (charged at signup) wherever the plan is valid, so these tests
    // also prove that a rejected creation never reaches the payment provider.
    const pro = () => aSubscriptionRequest().onPlan('pro');
    it.each([
      ['unknown plan', aSubscriptionRequest().onPlan('enterprise'), 'unknown_plan'],
      ['plan with different case', aSubscriptionRequest().onPlan('PRO'), 'unknown_plan'],
      ['unknown customer', pro().with('customer_id', 'cust_missing'), 'unknown_customer'],
      ['unknown payment method', pro().withPaymentMethod('pm_does_not_exist'), 'invalid_payment_method'],
      ['payment method of another customer', pro().withPaymentMethod('pm_other_card'), 'invalid_payment_method'],
    ])('%s -> 422 %s', async (_name, request, code) => {
      const res = await expectNoSideEffects(env(), () => env().api.createSubscription(request.build()));
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe(code);
    });
  });

  describe('GET /subscriptions/:id', () => {
    it('returns the stored subscription', async () => {
      env().seedCustomer();
      const created = await env().api.createSubscription(aSubscriptionRequest().build());

      const res = await env().api.getSubscription(created.body.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(created.body);
    });

    it('unknown id -> 404 not_found', async () => {
      const res = await env().api.getSubscription('sub_missing');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    });
  });

  describe('POST /subscriptions/:id/cancel', () => {
    it('trialing -> canceled: stops billing, writes audit and notification', async () => {
      env().seedCustomer();
      const created = await env().api.createSubscription(aSubscriptionRequest().build());
      env().clock.advanceDays(2);

      const res = await env().api.cancelSubscription(created.body.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'canceled', canceled_at: plusDays(TEST_START, 2) });
      expect(env().inspector.subscription(created.body.id)).toMatchObject({ status: 'canceled', next_charge_at: null });
      expect(env().inspector.auditLog(created.body.id).at(-1)).toMatchObject({
        from_status: 'trialing',
        to_status: 'canceled',
        event: 'CANCEL_REQUESTED',
        source: 'api',
      });
      expect(env().inspector.notifications(created.body.id)).toEqual([
        expect.objectContaining({ kind: 'subscription_canceled' }),
      ]);
    });

    it('canceling an already-canceled subscription -> 409, nothing written', async () => {
      env().seedCustomer();
      const created = await env().api.createSubscription(aSubscriptionRequest().build());
      await env().api.cancelSubscription(created.body.id);

      const res = await expectNoSideEffects(env(), () => env().api.cancelSubscription(created.body.id));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('invalid_transition');
      expect(env().inspector.subscription(created.body.id)!.status).toBe('canceled');
    });

    it('unknown id -> 404', async () => {
      const res = await expectNoSideEffects(env(), () => env().api.cancelSubscription('sub_missing'));
      expect(res.status).toBe(404);
    });
  });
});
