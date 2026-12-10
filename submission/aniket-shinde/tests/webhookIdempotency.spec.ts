import { beforeEach, describe, expect, it } from 'vitest';
import { WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('Webhook idempotency & duplicate delivery', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('same event_id delivered twice: transition happens exactly once', async () => {
    const id = await env.subscriptionIn('trialing');
    const evt = Evt.paymentSucceeded(id, 'inv_ext_1').withEventId('evt_dup');
    const first = await env.webhooks.send(evt);
    const second = await env.webhooks.send(evt);
    expect(first.body.status).toBe('applied');
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('duplicate');
    expect(env.db.auditLog(id).filter((e) => e.kind === 'transition')).toHaveLength(1);
    await env.invariants.assertHolds(id);
  });

  it('duplicate creates no extra invoice/payment row and records the redelivery', async () => {
    const id = await env.subscriptionIn('trialing');
    const evt = Evt.paymentSucceeded(id, 'inv_ext_1').withEventId('evt_dup');
    for (let i = 0; i < 3; i++) await env.webhooks.send(evt);
    expect(env.db.invoices(id)).toHaveLength(1);
    expect(env.db.webhookEvents()).toHaveLength(1);
    expect(env.db.webhookEvent('evt_dup')).toMatchObject({ outcome: 'applied', deliveries: 3 });
  });

  it('duplicate never triggers a provider charge', async () => {
    const id = await env.subscriptionIn('trialing');
    const evt = Evt.paymentSucceeded(id, 'inv_ext_1');
    await env.webhooks.send(evt); await env.webhooks.send(evt);
    expect(env.provider.callCount).toBe(0);
  });

  it('REGRESSION GUARD: replaying one payment.failed must not burn through the retry budget', async () => {
    const id = await env.subscriptionIn('past_due');
    const evt = Evt.paymentFailed(id, 'inv_ext_1');
    for (let i = 0; i < 5; i++) await env.webhooks.send(evt);
    expect(env.db.subscription(id)).toMatchObject({ status: 'past_due', failedRetries: 1 });
    await env.invariants.assertHolds(id);
  });

  it('a different event_id for an already-failed invoice is ignored (no double counting)', async () => {
    const id = await env.subscriptionIn('past_due');
    await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'));
    const again = await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1')); // new event_id, same invoice
    expect(again.body.status).toBe('ignored');
    expect(env.db.subscription(id)!.failedRetries).toBe(1);
  });

  it('a different event_id for an already-paid invoice is ignored and keeps one invoice', async () => {
    const id = await env.subscriptionIn('trialing');
    await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
    const again = await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
    expect(again.body.status).toBe('ignored');
    expect(env.db.invoices(id)).toHaveLength(1);
    expect(env.db.webhookEvents()).toHaveLength(2); // both recorded, only the first applied
    expect(env.db.webhookEvents().map((e) => e.outcome)).toEqual(['applied', 'ignored']);
  });

  it('refund replay does not double-refund or error', async () => {
    const id = await env.subscriptionIn('trialing');
    await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_1'));
    const refund = Evt.paymentRefunded(id, 'inv_ext_1');
    await env.webhooks.send(refund);
    expect((await env.webhooks.send(refund)).body.status).toBe('duplicate');
    expect(env.db.auditLog(id).filter((e) => e.trigger === 'REFUNDED')).toHaveLength(1);
  });

  it('invalid-signature deliveries do not consume the event_id (a later valid retry still applies)', async () => {
    const id = await env.subscriptionIn('trialing');
    const evt = Evt.paymentSucceeded(id, 'inv_ext_1').withEventId('evt_retry');
    expect((await env.webhooks.sendForged(evt)).status).toBe(401);
    const ok = await env.webhooks.send(evt);
    expect(ok.body.status).toBe('applied');
    expect(env.db.subscription(id)!.status).toBe('active');
  });

  // Bonus: concurrency
  it('BONUS: the same event delivered 5x in parallel is applied exactly once', async () => {
    const id = await env.subscriptionIn('trialing');
    const evt = Evt.paymentSucceeded(id, 'inv_ext_1').withEventId('evt_race');
    const results = await Promise.all(Array.from({ length: 5 }, () => env.webhooks.send(evt)));
    const statuses = results.map((r) => r.body.status).sort();
    expect(statuses).toEqual(['applied', 'duplicate', 'duplicate', 'duplicate', 'duplicate']);
    expect(env.db.invoices(id)).toHaveLength(1);
    expect(env.db.webhookEvent('evt_race')!.deliveries).toBe(5);
  });
});
