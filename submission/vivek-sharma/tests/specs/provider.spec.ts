import { describe, it, expect } from 'vitest';
import { subscriptionRequest, webhook } from '../framework/builders';
import { ApiAssertions, ProviderAssertions } from '../framework/assertions';
import { useTestEnvironment } from '../framework/TestEnvironment';

/** C) payment failure handling and F) mocked provider interaction (count AND arguments). */
describe('Payment failure handling', () => {
  const env = useTestEnvironment();

  it('decline on creation (basic) -> 402, subscription is past_due (not active), failure recorded', async () => {
    env().provider.alwaysDecline('insufficient_funds');

    const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

    ApiAssertions.expectStatus(res, 402);
    expect(res.body).toMatchObject({ error: 'payment_declined', reason: 'insufficient_funds' });
    const sub = res.body.subscription as { id: string; status: string };
    expect(sub.status).toBe('past_due');
    env().dbAssert.expectSubscriptionStatus(sub.id, 'past_due');
    expect(env().repos.invoicesFor(sub.id)).toMatchObject([{ status: 'failed', provider_ref: null, amount_cents: 1900 }]);
    env().dbAssert.expectAuditTransitions(sub.id, [
      [null, 'trialing'],
      ['trialing', 'past_due'],
    ]);
    ProviderAssertions.expectChargeCount(env().provider, 1);
    env().invariants.expectAll(sub.id);
  });

  it('provider timeout on creation -> 504, no phantom active subscription, no paid invoice', async () => {
    env().provider.alwaysTimeout();

    const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

    ApiAssertions.expectStatus(res, 504);
    expect(res.body).toMatchObject({ error: 'provider_timeout' });
    const id = (res.body.subscription as { id: string }).id;
    expect(env().repos.subscription(id)?.status).not.toBe('active');
    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
    expect(env().repos.invoicesFor(id).filter((i) => i.status === 'paid')).toHaveLength(0);
    expect(env().repos.invoicesFor(id)).toMatchObject([{ status: 'failed', provider_ref: null }]);
    env().invariants.expectAll(id);
  });

  it('payment.failed webhook moves active -> past_due (not canceled) and is recorded', async () => {
    const id = await env().subscriptionIn('active');

    await env().deliver(webhook().failed().forSubscription(id).withEventId('evt_pf').build());

    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
    expect(env().repos.subscription(id)?.canceled_at).toBeNull();
    expect(env().repos.invoicesFor(id).at(-1)).toMatchObject({ status: 'failed' });
    expect(env().repos.auditFor(id).at(-1)).toMatchObject({
      from_status: 'active',
      to_status: 'past_due',
      trigger_name: 'RECURRING_CHARGE_FAILED',
      source: 'webhook',
    });
    expect(env().repos.webhookEvents('evt_pf')).toMatchObject([{ type: 'payment.failed', outcome: 'processed' }]);
  });

  it('a failed charge never produces a "paid" record', async () => {
    const id = await env().subscriptionIn('trialing');

    await env().deliver(webhook().failed().forSubscription(id).build());

    expect(env().repos.invoicesFor(id).filter((i) => i.status === 'paid')).toHaveLength(0);
    env().invariants.expectAll(id);
  });
});

describe('Provider interaction (mock)', () => {
  const env = useTestEnvironment();

  it('exactly one charge per genuine billing attempt', async () => {
    await env().createSubscription('basic');
    ProviderAssertions.expectChargeCount(env().provider, 1);

    await env().createSubscription('basic');
    ProviderAssertions.expectChargeCount(env().provider, 2);
  });

  it('charge arguments: amount, currency, customer, payment method and a per-invoice idempotency key', async () => {
    env().db.prepare('INSERT INTO customers (id, email) VALUES (?, ?)').run('cust_002', 'cust_002@example.com');

    const res = await env().api.createSubscription(
      subscriptionRequest().onPlan('basic').forCustomer('cust_002').withPaymentMethod('pm_test_mc_5555').build(),
    );

    const [invoice] = env().repos.invoicesFor(res.body.id as string);
    ProviderAssertions.expectChargedOnce(env().provider, {
      customerId: 'cust_002',
      paymentMethodId: 'pm_test_mc_5555',
      amountCents: 1900,
      currency: 'USD',
      idempotencyKey: `charge:${invoice?.id}`,
    });
  });

  it.each([
    ['unknown plan', subscriptionRequest().onPlan('platinum').build()],
    ['missing customer', subscriptionRequest().onPlan('basic').without('customer_id').build()],
    ['unknown customer', subscriptionRequest().onPlan('basic').forCustomer('cust_missing').build()],
    ['invalid payment method', subscriptionRequest().onPlan('basic').withPaymentMethod('nope').build()],
  ])('no charge for rejected creation (%s)', async (_label, body) => {
    await env().api.createSubscription(body);

    ProviderAssertions.expectNoCharges(env().provider);
  });

  it('no charge for a replayed webhook, a webhook-driven transition, or a cancel', async () => {
    const id = await env().createSubscription('basic');
    env().provider.clearCalls();
    const failed = webhook().failed().forSubscription(id).withEventId('evt_replay').build();

    await env().deliver(failed);
    await env().deliver(failed); // replay
    await env().deliver(webhook().succeeded().forSubscription(id).build()); // retry success
    await env().api.cancelSubscription(id);

    ProviderAssertions.expectNoCharges(env().provider);
  });

  it('success outcome -> paid invoice and active subscription', async () => {
    env().provider.alwaysSucceed();

    const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

    ApiAssertions.expectStatus(res, 201);
    env().dbAssert.expectSubscriptionStatus(res.body.id as string, 'active');
    expect(env().repos.invoicesFor(res.body.id as string)).toMatchObject([{ status: 'paid' }]);
  });

  it('decline outcome -> 402, failed invoice, past_due', async () => {
    env().provider.alwaysDecline();

    const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

    ApiAssertions.expectStatus(res, 402);
    const id = (res.body.subscription as { id: string }).id;
    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ status: 'failed' }]);
  });

  it('timeout outcome -> 504, state and invoices stay consistent', async () => {
    env().provider.alwaysTimeout();

    const res = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

    ApiAssertions.expectStatus(res, 504);
    const id = (res.body.subscription as { id: string }).id;
    env().invariants.expectAll(id);
    ProviderAssertions.expectChargeCount(env().provider, 1);
  });

  it('every billing attempt carries its own idempotency key (timeout, then success)', async () => {
    env().provider.sequence({ kind: 'timeout' }, { kind: 'succeed' });

    const first = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());
    const second = await env().api.createSubscription(subscriptionRequest().onPlan('basic').build());

    expect([first.status, second.status]).toEqual([504, 201]);
    const keys = env().provider.calls.map((c) => c.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });
});
