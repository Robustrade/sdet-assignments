import { describe, it, expect } from 'vitest';
import { PLANS } from '../../src/plans';
import { SubscriptionStateMachine } from '../../src/stateMachine';
import { webhook } from '../framework/builders';
import { ApiAssertions, ProviderAssertions } from '../framework/assertions';
import { useTestEnvironment } from '../framework/TestEnvironment';

/** E) State-machine invariants through the real API / webhook path, with DB + audit checks. */
describe('Lifecycle: valid transitions', () => {
  const env = useTestEnvironment();

  it('trialing -> active (trial ends, first charge succeeds)', async () => {
    const id = await env().subscriptionIn('trialing');

    const res = await env().deliver(webhook().succeeded().forSubscription(id).build());

    ApiAssertions.expectStatus(res, 200);
    expect(res.body).toMatchObject({ status: 'processed', subscription_status: 'active' });
    expect((await env().api.getSubscription(id)).body.status).toBe('active');
    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ status: 'paid', amount_cents: 4900 }]);
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'active'],
    ]);
    expect(env().notifier.count).toBe(1);
    ProviderAssertions.expectNoCharges(env().provider);
    env().invariants.expectAll(id);
  });

  it('trialing -> past_due (trial ends, first charge fails)', async () => {
    const id = await env().subscriptionIn('trialing');

    await env().deliver(webhook().failed().forSubscription(id).build());

    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ status: 'failed' }]);
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'past_due'],
    ]);
    env().invariants.expectAll(id);
  });

  it('active -> past_due (recurring charge fails)', async () => {
    const id = await env().subscriptionIn('active');

    await env().deliver(webhook().failed().forSubscription(id).build());

    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
    expect(env().repos.invoicesFor(id).map((i) => i.status)).toEqual(['paid', 'failed']);
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'active'],
      ['active', 'past_due'],
    ]);
    env().invariants.expectAll(id);
  });

  it('past_due -> active (retry charge succeeds)', async () => {
    const id = await env().subscriptionIn('past_due');

    await env().deliver(webhook().succeeded().forSubscription(id).build());

    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.invoicesFor(id).map((i) => i.status)).toEqual(['failed', 'paid']);
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'past_due'],
      ['past_due', 'active'],
    ]);
    env().invariants.expectAll(id);
  });

  it('past_due -> canceled (retries exhausted after 3 failed retries)', async () => {
    const id = await env().subscriptionIn('past_due');
    const statuses: string[] = [];

    for (let retry = 1; retry <= 3; retry++) {
      await env().deliver(webhook().failed().forSubscription(id).build());
      statuses.push(env().repos.subscription(id)?.status ?? 'missing');
    }

    expect(statuses).toEqual(['past_due', 'past_due', 'canceled']);
    expect(env().repos.invoicesFor(id).every((i) => i.status === 'failed')).toBe(true);
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'past_due'],
      ['past_due', 'canceled'],
    ]);
    env().invariants.expectAll(id);
  });

  it('active -> canceled (API cancel) and cancellation stops future billing', async () => {
    const id = await env().subscriptionIn('active');

    const res = await env().api.cancelSubscription(id);
    const laterBilling = await env().deliver(webhook().succeeded().forSubscription(id).build());

    ApiAssertions.expectStatus(res, 200);
    expect(laterBilling.body).toMatchObject({ status: 'ignored' });
    env().dbAssert.expectSubscriptionStatus(id, 'canceled');
    env().dbAssert.expectInvoiceCount(id, 1); // only the original paid invoice
    ProviderAssertions.expectNoCharges(env().provider);
    env().invariants.expectAll(id);
  });

  it('trialing -> canceled (API cancel)', async () => {
    const id = await env().subscriptionIn('trialing');

    ApiAssertions.expectStatus(await env().api.cancelSubscription(id), 200);

    env().dbAssert.expectSubscriptionStatus(id, 'canceled');
    expect(env().repos.subscription(id)?.canceled_at).not.toBeNull();
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'canceled'],
    ]);
    env().invariants.expectAll(id);
  });

  it('API cancel from past_due is not a documented transition -> 409, state unchanged', async () => {
    const id = await env().subscriptionIn('past_due');

    const res = await env().api.cancelSubscription(id);

    ApiAssertions.expectStatus(res, 409);
    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
  });

  it('plan price / trial rules are applied consistently at creation and billing', async () => {
    const basic = PLANS.basic!;
    const pro = PLANS.pro!;

    // basic: no trial, charged at creation with the plan price
    const basicId = await env().createSubscription('basic');
    expect(env().repos.subscription(basicId)).toMatchObject({ plan_id: 'basic', trial_ends_at: null, status: 'active' });
    expect(env().repos.invoicesFor(basicId)).toMatchObject([{ amount_cents: basic.priceCents }]);
    ProviderAssertions.expectChargedOnce(env().provider, { amountCents: basic.priceCents });

    // pro: trial first, then billed at the plan price
    const proId = await env().createSubscription('pro');
    const trialEnd = env().repos.subscription(proId)?.trial_ends_at;
    expect(trialEnd).toBe(new Date(env().clock.now().getTime() + pro.trialDays * 86_400_000).toISOString());
    await env().deliver(webhook().succeeded().forSubscription(proId).withAmount(pro.priceCents).build());
    expect(env().repos.invoicesFor(proId)).toMatchObject([{ amount_cents: pro.priceCents, status: 'paid' }]);
  });

  it('the documented transition table has exactly the 7 edges exercised in this file', () => {
    expect(SubscriptionStateMachine.validTransitions()).toHaveLength(7);
  });
});

describe('Lifecycle: invalid transitions are impossible', () => {
  const env = useTestEnvironment();

  it('canceled -> active: stray payment.succeeded is ignored, recorded, creates no invoice', async () => {
    const id = await env().subscriptionIn('canceled');
    const auditBefore = env().repos.auditFor(id).length;
    const notifiedBefore = env().notifier.count;

    const res = await env().deliver(webhook().succeeded().forSubscription(id).withEventId('evt_stray_1').build());

    ApiAssertions.expectStatus(res, 200);
    expect(res.body).toMatchObject({ status: 'ignored', reason: 'subscription_canceled' });
    env().dbAssert.expectSubscriptionStatus(id, 'canceled');
    env().dbAssert.expectNoInvoices();
    expect(env().repos.auditFor(id)).toHaveLength(auditBefore);
    expect(env().repos.webhookEvents('evt_stray_1')).toMatchObject([{ outcome: 'ignored_invalid_transition' }]);
    expect(env().notifier.count).toBe(notifiedBefore);
    ProviderAssertions.expectNoCharges(env().provider);
    env().invariants.expectAll(id);
  });

  it('canceled -> past_due: stray payment.failed is ignored and records no failed invoice', async () => {
    const id = await env().subscriptionIn('canceled');

    await env().deliver(webhook().failed().forSubscription(id).build());

    env().dbAssert.expectSubscriptionStatus(id, 'canceled');
    env().dbAssert.expectNoInvoices();
    env().invariants.expectAll(id);
  });

  it.each(['succeeded', 'failed', 'refunded'] as const)('canceled stays canceled for a payment.%s webhook', async (kind) => {
    const id = await env().subscriptionIn('canceled');
    const auditBefore = env().repos.auditFor(id).length;

    const res = await env().deliver(webhook()[kind]().forSubscription(id).build());

    ApiAssertions.expectStatus(res, 200);
    env().dbAssert.expectSubscriptionStatus(id, 'canceled');
    expect(env().repos.auditFor(id)).toHaveLength(auditBefore);
  });

  it('active never returns to trialing, whatever webhook arrives', async () => {
    const id = await env().subscriptionIn('active');

    await env().deliver(webhook().succeeded().forSubscription(id).build()); // recurring success
    await env().deliver(webhook().refunded().forSubscription(id).withInvoice(env().repos.invoicesFor(id)[0]!.id).build());

    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.auditFor(id).some((a) => a.to_status === 'trialing' && a.from_status !== null)).toBe(false);
    env().invariants.expectAll(id);
  });

  it('payment.failed arriving AFTER payment.succeeded for the same invoice does not regress active', async () => {
    const id = await env().subscriptionIn('trialing');
    await env().deliver(webhook().succeeded().forSubscription(id).withInvoice('inv_same').build());

    const stale = await env().deliver(webhook().failed().forSubscription(id).withInvoice('inv_same').build());

    ApiAssertions.expectStatus(stale, 200);
    expect(stale.body).toMatchObject({ status: 'ignored', reason: 'invoice_already_settled' });
    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ id: 'inv_same', status: 'paid' }]);
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'active'],
    ]);
    env().invariants.expectAll(id);
  });
});
