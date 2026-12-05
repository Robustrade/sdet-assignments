import { describe, it, expect } from 'vitest';
import { PLANS } from '../../src/plans';
import { subscriptionRequest } from '../framework/builders';
import { ApiAssertions, ProviderAssertions } from '../framework/assertions';
import { useTestEnvironment } from '../framework/TestEnvironment';

const DAY_MS = 86_400_000;

/** API contract + validation: functional expectations A (creation) and B (validation failures), plus plan change. */
describe('API: subscriptions', () => {
  const env = useTestEnvironment();

  describe('A) creation & activation', () => {
    it('basic plan is charged immediately and created `active`', async () => {
      const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

      ApiAssertions.expectStatus(res, 201);
      ApiAssertions.expectSubscriptionShape(res.body);
      expect(res.body).toMatchObject({ plan: 'basic', status: 'active', trial_ends_at: null });

      const id = res.body.id as string;
      env().dbAssert.expectSubscriptionStatus(id, 'active');
      expect(env().repos.invoicesFor(id)).toMatchObject([{ status: 'paid', amount_cents: 1900, currency: 'USD' }]);
      env().dbAssert.expectAuditTransitions(id, [
        [null, 'trialing'],
        ['trialing', 'active'],
      ]);
      env().invariants.expectAll(id);
    });

    it('pro plan is created `trialing` with trial_ends_at = now + 14 days and no charge yet', async () => {
      const res = await env().api.createSubscription(subscriptionRequest().onPlan('pro').build());

      ApiAssertions.expectStatus(res, 201);
      const expectedTrialEnd = new Date(env().clock.now().getTime() + PLANS.pro!.trialDays * DAY_MS).toISOString();
      expect(res.body).toMatchObject({ plan: 'pro', status: 'trialing', trial_ends_at: expectedTrialEnd });

      ProviderAssertions.expectNoCharges(env().provider);
      env().dbAssert.expectNoInvoices();
      env().dbAssert.expectAuditTransitions(res.body.id as string, [[null, 'trialing']]);
    });

    it('provider is called once with the correct amount / customer / payment method / reference', async () => {
      const res = await env().api.createSubscription(
        subscriptionRequest().onPlan('basic').forCustomer('cust_001').withPaymentMethod('pm_test_visa_4242').build(),
      );
      const [invoice] = env().repos.invoicesFor(res.body.id as string);

      ProviderAssertions.expectChargedOnce(env().provider, {
        customerId: 'cust_001',
        paymentMethodId: 'pm_test_visa_4242',
        amountCents: 1900,
        currency: 'USD',
        idempotencyKey: `charge:${invoice?.id}`,
      });
      expect(invoice?.provider_ref).toMatch(/^ch_mock_/);
    });

    it('API response agrees with the persisted subscription row', async () => {
      const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());
      const row = env().repos.subscription(res.body.id as string);

      expect(res.body).toMatchObject({
        id: row?.id,
        customer_id: row?.customer_id,
        plan: row?.plan_id,
        status: row?.status,
        trial_ends_at: row?.trial_ends_at,
        created_at: row?.created_at,
      });
    });

    it('GET /subscriptions/{id} returns the same payload as creation', async () => {
      const created = await env().api.createSubscription(subscriptionRequest().build());
      const fetched = await env().api.getSubscription(created.body.id as string);

      ApiAssertions.expectStatus(fetched, 200);
      expect(fetched.body).toEqual(created.body);
    });

    it('GET unknown id returns 404 with an error payload', async () => {
      const res = await env().api.getSubscription('sub_missing');

      ApiAssertions.expectStatus(res, 404);
      ApiAssertions.expectError(res.body);
    });

    it('cancel returns 200 with the canceled subscription', async () => {
      const id = await env().createSubscription('pro');
      const res = await env().api.cancelSubscription(id);

      ApiAssertions.expectStatus(res, 200);
      ApiAssertions.expectSubscriptionShape(res.body);
      expect(res.body).toMatchObject({ id, status: 'canceled' });
      expect(res.body.canceled_at).toEqual(expect.any(String));
    });

    it('cancel unknown id returns 404', async () => {
      ApiAssertions.expectStatus(await env().api.cancelSubscription('sub_missing'), 404);
    });
  });

  describe('B) validation failures (no rows, no provider calls)', () => {
    const expectNothingPersistedOrCharged = () => {
      env().dbAssert.expectNoSubscriptions();
      env().dbAssert.expectNoInvoices();
      ProviderAssertions.expectNoCharges(env().provider);
    };

    it('unknown plan -> 422', async () => {
      const res = await env().api.createSubscription(subscriptionRequest().onPlan('platinum').build());

      ApiAssertions.expectStatus(res, 422);
      ApiAssertions.expectError(res.body);
      expectNothingPersistedOrCharged();
    });

    it('prototype keys are not treated as plans ("constructor") -> 422', async () => {
      ApiAssertions.expectStatus(
        await env().api.createSubscription(subscriptionRequest().onPlan('constructor').build()),
        422,
      );
      expectNothingPersistedOrCharged();
    });

    it.each(['customer_id', 'plan', 'payment_method_id'] as const)('missing %s -> 400', async (field) => {
      const res = await env().api.createSubscription(subscriptionRequest().without(field).build());

      ApiAssertions.expectStatus(res, 400);
      expect(res.body).toMatchObject({ error: 'validation_error', fields: [field] });
      expectNothingPersistedOrCharged();
    });

    it('unknown customer -> 404', async () => {
      const res = await env().api.createSubscription(subscriptionRequest().forCustomer('cust_missing').build());

      ApiAssertions.expectStatus(res, 404);
      ApiAssertions.expectError(res.body);
      expectNothingPersistedOrCharged();
    });

    it('invalid payment method -> 400', async () => {
      const res = await env().api.createSubscription(subscriptionRequest().withPaymentMethod('card_123').build());

      ApiAssertions.expectStatus(res, 400);
      expect(res.body).toMatchObject({ error: 'invalid_payment_method' });
      expectNothingPersistedOrCharged();
    });

    it('malformed JSON body -> 400', async () => {
      const res = await env().api.createSubscriptionRaw('{"customer_id": ');

      ApiAssertions.expectStatus(res, 400);
      ApiAssertions.expectError(res.body);
      expectNothingPersistedOrCharged();
    });

    it('cancel an already-canceled subscription -> 409, no new audit row, no provider call', async () => {
      const id = await env().createSubscription('pro');
      ApiAssertions.expectStatus(await env().api.cancelSubscription(id), 200);

      const again = await env().api.cancelSubscription(id);

      ApiAssertions.expectStatus(again, 409);
      expect(again.body).toMatchObject({ error: 'already_canceled' });
      env().dbAssert.expectSubscriptionStatus(id, 'canceled');
      env().dbAssert.expectAuditTransitions(id, [
        [null, 'trialing'],
        ['trialing', 'canceled'],
      ]);
      ProviderAssertions.expectNoCharges(env().provider);
    });
  });

  describe('plan change', () => {
    it.each(['trialing', 'active'] as const)('%s pro -> basic updates the plan with no charge and no invoice', async (state) => {
      const id = await env().subscriptionIn(state);
      const invoicesBefore = env().repos.invoicesFor(id).length;

      const res = await env().api.changePlan(id, { plan: 'basic' });

      ApiAssertions.expectStatus(res, 200);
      expect(res.body).toMatchObject({ id, plan: 'basic', status: state });
      expect(env().repos.subscription(id)?.plan_id).toBe('basic');
      expect(env().repos.invoicesFor(id)).toHaveLength(invoicesBefore);
      ProviderAssertions.expectNoCharges(env().provider);
      expect(env().repos.auditFor(id).at(-1)).toMatchObject({ trigger_name: 'PLAN_CHANGE', from_status: state, to_status: state });
      env().invariants.expectAll(id);
    });

    it('rejects unknown plan (422), missing plan (400), same plan (409) and unknown subscription (404)', async () => {
      const id = await env().createSubscription('pro');

      expect((await env().api.changePlan(id, { plan: 'platinum' })).status).toBe(422);
      expect((await env().api.changePlan(id, {})).status).toBe(400);
      expect((await env().api.changePlan(id, { plan: 'pro' })).status).toBe(409);
      expect((await env().api.changePlan('sub_missing', { plan: 'basic' })).status).toBe(404);
      expect(env().repos.subscription(id)?.plan_id).toBe('pro');
    });

    it.each(['past_due', 'canceled'] as const)('is rejected for a %s subscription (409)', async (state) => {
      const id = await env().subscriptionIn(state);

      const res = await env().api.changePlan(id, { plan: 'basic' });

      ApiAssertions.expectStatus(res, 409);
      expect(env().repos.subscription(id)?.plan_id).toBe('pro');
    });
  });
});
