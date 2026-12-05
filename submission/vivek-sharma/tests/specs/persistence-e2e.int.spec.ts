import { describe, it, expect } from 'vitest';
import { PLANS } from '../../src/plans';
import { subscriptionRequest, webhook } from '../framework/builders';
import { ApiAssertions, ProviderAssertions } from '../framework/assertions';
import { useTestEnvironment, type TestEnvironment } from '../framework/TestEnvironment';

/** G) persistence & auditability, and the required invariants, checked at EVERY lifecycle stage. */
describe('Persistence, auditability & invariants', () => {
  const env = useTestEnvironment();

  /** Persisted state must equal API-visible state, and every invariant must hold, at this point in time. */
  async function checkpoint(e: TestEnvironment, id: string, expectedStatus: string) {
    const api = await e.api.getSubscription(id);
    const row = e.repos.subscription(id);
    expect(api.body.status).toBe(expectedStatus);
    expect(row?.status).toBe(expectedStatus);
    expect(api.body).toMatchObject({
      id: row?.id,
      plan: row?.plan_id,
      status: row?.status,
      trial_ends_at: row?.trial_ends_at,
      updated_at: row?.updated_at,
      canceled_at: row?.canceled_at,
    });
    e.invariants.expectAll(id);
  }

  it('subscription / invoice / audit rows match the API-visible state after each step of a full lifecycle', async () => {
    const e = env();
    const id = await e.createSubscription('pro');
    await checkpoint(e, id, 'trialing');
    expect(e.repos.invoicesFor(id)).toHaveLength(0);

    await e.deliver(webhook().succeeded().forSubscription(id).build());
    await checkpoint(e, id, 'active');
    expect(e.repos.invoicesFor(id).map((i) => i.status)).toEqual(['paid']);

    await e.deliver(webhook().failed().forSubscription(id).build());
    await checkpoint(e, id, 'past_due');
    expect(e.repos.invoicesFor(id).map((i) => i.status)).toEqual(['paid', 'failed']);

    await e.deliver(webhook().succeeded().forSubscription(id).build());
    await checkpoint(e, id, 'active');
    expect(e.repos.invoicesFor(id).map((i) => i.status)).toEqual(['paid', 'failed', 'paid']);

    ApiAssertions.expectStatus(await e.api.cancelSubscription(id), 200);
    await checkpoint(e, id, 'canceled');

    // Invariant: exactly one audit row per state change, with an unbroken chain.
    e.dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'active'],
      ['active', 'past_due'],
      ['past_due', 'active'],
      ['active', 'canceled'],
    ]);
  });

  it('timestamps are coherent: created <= updated, audit ordered, canceled_at == last audit time', async () => {
    const e = env();
    const id = await e.createSubscription('pro');
    e.clock.advanceDays(14);
    await e.deliver(webhook().succeeded().forSubscription(id).build());
    e.clock.advanceDays(30);
    await e.api.cancelSubscription(id);

    const row = e.repos.subscription(id)!;
    const audit = e.repos.auditFor(id);
    expect(new Date(row.updated_at).getTime()).toBeGreaterThan(new Date(row.created_at).getTime());
    expect(audit.map((a) => a.created_at)).toEqual([...audit.map((a) => a.created_at)].sort());
    expect(row.canceled_at).toBe(audit.at(-1)?.created_at);
    expect(row.updated_at).toBe(audit.at(-1)?.created_at);
    expect(e.repos.invoicesFor(id)[0]?.created_at).toBe(audit[1]?.created_at);
  });

  it('no contradictory records: a subscription whose only invoice failed is never active', async () => {
    const e = env();
    const id = await e.subscriptionIn('trialing');
    await e.deliver(webhook().failed().forSubscription(id).build());

    expect(e.repos.invoicesFor(id).map((i) => i.status)).toEqual(['failed']);
    expect(e.repos.subscription(id)?.status).not.toBe('active');
    e.invariants.expectAll(id);
  });

  it('invoice rows reference only existing subscriptions (referential integrity)', async () => {
    const e = env();
    await e.createSubscription('basic');

    const orphans = e.db
      .prepare('SELECT COUNT(*) AS n FROM invoices WHERE subscription_id NOT IN (SELECT id FROM subscriptions)')
      .get();
    expect(orphans).toEqual({ n: 0 });
  });

  describe('required invariants', () => {
    it('never active without at least one successful persisted payment record', async () => {
      const e = env();
      const viaWebhook = await e.subscriptionIn('active');
      const viaCreation = await e.createSubscription('basic');

      for (const id of [viaWebhook, viaCreation]) {
        expect(e.repos.subscription(id)?.status).toBe('active');
        expect(e.repos.invoicesFor(id).filter((i) => i.status === 'paid').length).toBeGreaterThanOrEqual(1);
      }

      // and a declined creation can never be active
      e.provider.alwaysDecline();
      const declined = await e.api.createSubscription(subscriptionRequest().onPlan('basic').build());
      expect((declined.body.subscription as { status: string }).status).not.toBe('active');
    });

    it('a canceled subscription never transitions again, regardless of subsequent webhooks', async () => {
      const e = env();
      const id = await e.subscriptionIn('canceled');
      const auditBefore = e.repos.auditFor(id);

      for (const kind of ['succeeded', 'failed', 'refunded'] as const) {
        await e.deliver(webhook()[kind]().forSubscription(id).build());
      }
      await e.api.cancelSubscription(id);
      await e.api.changePlan(id, { plan: 'basic' });

      expect(e.repos.subscription(id)?.status).toBe('canceled');
      expect(e.repos.auditFor(id)).toEqual(auditBefore);
    });

    it('duplicate webhook delivery never produces duplicate invoices, payments or provider charges', async () => {
      const e = env();
      const id = await e.subscriptionIn('trialing');
      const evt = webhook().succeeded().forSubscription(id).withEventId('evt_inv').build();

      for (let i = 0; i < 3; i++) await e.deliver(evt);

      e.dbAssert.expectInvoiceCount(id, 1);
      ProviderAssertions.expectNoCharges(e.provider);
      e.invariants.noDuplicateProcessing();
    });

    it('the provider is called at most once per genuine billing attempt', async () => {
      const e = env();
      const id = await e.createSubscription('basic'); // one genuine attempt
      await e.deliver(webhook().succeeded().forSubscription(id).build()); // recurring success
      await e.deliver(webhook().succeeded().forSubscription(id).withEventId('evt_x').build());

      ProviderAssertions.expectChargeCount(e.provider, 1);
    });

    it('plan price is applied consistently between creation and billing', async () => {
      const e = env();
      const id = await e.createSubscription('basic');

      const [invoice] = e.repos.invoicesFor(id);
      expect(invoice?.amount_cents).toBe(PLANS.basic!.priceCents);
      expect(e.provider.lastCall()?.amountCents).toBe(invoice?.amount_cents);
    });
  });

  it('webhook_events records every received event with its outcome, including no-ops', async () => {
    const e = env();
    const id = await e.subscriptionIn('trialing');
    const ok = webhook().succeeded().forSubscription(id).withEventId('evt_ok').build();
    await e.deliver(ok);
    await e.deliver(ok);
    await e.deliver(webhook().failed().forSubscription(id).withInvoice(e.repos.invoicesFor(id)[0]!.id).withEventId('evt_stale').build());

    expect(e.repos.webhookEvents().map((w) => [w.event_id, w.outcome])).toEqual([
      ['evt_ok', 'processed'],
      ['evt_ok', 'duplicate_noop'],
      ['evt_stale', 'ignored_invalid_transition'],
    ]);
  });
});

/** End-to-end flows: request/webhook -> service -> DB -> provider. */
describe('E2E flows', () => {
  const env = useTestEnvironment();

  it('happy path: create pro (trialing) -> trial ends, charge succeeds -> active -> cancel -> canceled', async () => {
    const e = env();
    const created = await e.api.createSubscription(subscriptionRequest().onPlan('pro').build());
    const id = created.body.id as string;
    expect(created.body.status).toBe('trialing');

    e.clock.advanceDays(14);
    await e.deliver(webhook().succeeded().forSubscription(id).withAmount(PLANS.pro!.priceCents).build());
    expect((await e.api.getSubscription(id)).body.status).toBe('active');

    await e.api.cancelSubscription(id);

    expect((await e.api.getSubscription(id)).body.status).toBe('canceled');
    expect(e.notifier.notifySpy.mock.calls.map(([n]) => n.kind)).toEqual(['subscription.active', 'subscription.canceled']);
    ProviderAssertions.expectNoCharges(e.provider);
    e.invariants.expectAll(id);
  });

  it('decline path: basic decline (402, past_due) -> provider retry succeeds via webhook -> active', async () => {
    const e = env();
    e.provider.alwaysDecline('do_not_honor');
    const res = await e.api.createSubscription(subscriptionRequest().onPlan('basic').build());
    expect(res.status).toBe(402);
    const id = (res.body.subscription as { id: string }).id;
    const failedInvoice = e.repos.invoicesFor(id)[0]!;

    const retry = await e.deliver(webhook().succeeded().forSubscription(id).withInvoice(failedInvoice.id).build());

    expect(retry.body).toMatchObject({ status: 'processed', subscription_status: 'active' });
    expect(e.repos.invoicesFor(id)).toMatchObject([{ id: failedInvoice.id, status: 'paid' }]);
    ProviderAssertions.expectChargeCount(e.provider, 1);
    e.invariants.expectAll(id);
  });

  it('failure path: active -> payment.failed -> past_due -> retry succeeds -> active', async () => {
    const e = env();
    const id = await e.subscriptionIn('active');

    await e.deliver(webhook().failed().forSubscription(id).build());
    expect(e.repos.subscription(id)?.status).toBe('past_due');
    await e.deliver(webhook().succeeded().forSubscription(id).build());

    expect(e.repos.subscription(id)?.status).toBe('active');
    expect(e.repos.invoicesFor(id).map((i) => i.status)).toEqual(['paid', 'failed', 'paid']);
    e.invariants.expectAll(id);
  });

  it('dunning path: past_due -> retries exhausted -> canceled -> stray success ignored', async () => {
    const e = env();
    const id = await e.subscriptionIn('past_due');
    for (let i = 0; i < 3; i++) await e.deliver(webhook().failed().forSubscription(id).build());
    expect(e.repos.subscription(id)?.status).toBe('canceled');

    const stray = await e.deliver(webhook().succeeded().forSubscription(id).build());

    expect(stray.body).toMatchObject({ status: 'ignored' });
    expect(e.repos.subscription(id)?.status).toBe('canceled');
    expect(e.repos.invoicesFor(id).every((i) => i.status === 'failed')).toBe(true);
    e.invariants.expectAll(id);
  });

  it('duplicate + out-of-order deliveries mixed into a full lifecycle; invariants hold at the end', async () => {
    const e = env();
    const id = await e.createSubscription('pro');
    const paid = webhook().succeeded().forSubscription(id).withEventId('evt_paid').withInvoice('inv_a').build();
    const lateFail = webhook().failed().forSubscription(id).withEventId('evt_late_fail').withInvoice('inv_a').build();
    const recurringFail = webhook().failed().forSubscription(id).withEventId('evt_rec_fail').withInvoice('inv_b').build();

    await e.deliver(paid);
    await e.deliver(lateFail); // out-of-order: stale failure for a paid invoice
    await e.deliver(paid); // duplicate
    await e.deliver(recurringFail); // genuine failure -> past_due
    await e.deliver(recurringFail); // duplicate
    await e.deliver(webhook().succeeded().forSubscription(id).withInvoice('inv_b').build()); // retry of inv_b

    expect(e.repos.subscription(id)?.status).toBe('active');
    expect(e.repos.invoicesFor(id).map((i) => [i.id, i.status])).toEqual([
      ['inv_a', 'paid'],
      ['inv_b', 'paid'],
    ]);
    e.dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'active'],
      ['active', 'past_due'],
      ['past_due', 'active'],
    ]);
    e.dbAssert.expectWebhookProcessedOnce('evt_paid', 1);
    e.dbAssert.expectWebhookProcessedOnce('evt_rec_fail', 1);
    ProviderAssertions.expectNoCharges(e.provider);
    e.invariants.expectAll(id);
  });
});
