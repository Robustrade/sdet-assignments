import { vi } from 'vitest';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook } from '../../support/builders/WebhookEventBuilder';
import { assertInvariants } from '../../support/assertions/invariants';
import { createTestContext } from '../../support/context';

/** Each test breaks one rule on purpose, so the automatic afterEach check is turned off here. */
const brokenContext = () => createTestContext({ checkInvariants: false });

describe('assertInvariants (STRATEGY.md 9)', () => {
  it('passes for a healthy lifecycle with every kind of event', async () => {
    const ctx = brokenContext();
    const basic = await ctx.api.createOk(aSubscriptionRequest().build());
    const pro = await ctx.api.createOk(aSubscriptionRequest().forPlan('pro').build());
    ctx.provider.willTimeout();
    const pending = await ctx.api.createOk(aSubscriptionRequest().build());
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(pending.latestInvoice!.id).build());
    await ctx.webhooks.send(aWebhook().refunded().forInvoice(basic.latestInvoice!.id).withChargeId('ch_mock_1').build());
    ctx.clock.advance({ days: 14 });
    await ctx.api.runBilling();
    await ctx.api.cancel(pro.id);

    await expect(assertInvariants(ctx)).resolves.toBeUndefined();
  });

  it('1: an active subscription without a successful payment', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan('pro').build());
    ctx.db.prepare(`UPDATE subscriptions SET status = 'active' WHERE id = ?`).run(sub.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 1/);
  });

  it('2: a transition out of canceled in the audit log', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    await ctx.api.cancel(sub.id);
    ctx.db
      .prepare(
        `INSERT INTO subscription_transitions (subscription_id, from_status, to_status, trigger, at)
         VALUES (?, 'canceled', 'canceled', 'tamper', '2026-01-02T00:00:00.000Z')`,
      )
      .run(sub.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 2/);
  });

  // Invariant 3 (unique event_id and provider_charge_id) cannot be broken from outside:
  // the schema's PRIMARY KEY and UNIQUE reject it first (see persistence/schema.spec.ts).

  it('4: a provider call whose amount does not match its invoice', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    ctx.db.prepare('UPDATE invoices SET amount = 1 WHERE id = ?').run(sub.latestInvoice!.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 4/);
  });

  it('4: an invoice with no provider call', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    ctx.db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, amount, currency, status, created_at)
         VALUES ('inv_extra', ?, 999, 'USD', 'pending', '2026-01-02T00:00:00.000Z')`,
      )
      .run(sub.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 4/);
  });

  it('5: the API response differs from the database row', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    vi.spyOn(ctx.api, 'get').mockResolvedValue({ status: 200, body: { ...sub, status: 'past_due' } });

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 5/);
  });

  it('6: an active subscription whose latest invoice is failed', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    ctx.db.prepare(`UPDATE invoices SET status = 'failed' WHERE id = ?`).run(sub.latestInvoice!.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 6/);
  });

  it('7: a status that differs from the last audit-log row', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    ctx.db.prepare(`UPDATE subscriptions SET status = 'past_due' WHERE id = ?`).run(sub.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 7/);
  });

  it('reports every broken invariant at once', async () => {
    const ctx = brokenContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan('pro').build());
    ctx.db.prepare(`UPDATE subscriptions SET status = 'active' WHERE id = ?`).run(sub.id);

    await expect(assertInvariants(ctx)).rejects.toThrow(/Invariant 1[\s\S]*Invariant 7/);
  });
});
