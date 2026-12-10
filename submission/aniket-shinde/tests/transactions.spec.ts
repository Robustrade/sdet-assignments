import { beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder as Req, WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

/**
 * Partial-failure / atomicity tests. A DB failure is injected in the MIDDLE of an operation
 * (after some rows were already changed). The operation must leave no trace, and a retry must still work.
 */
describe('Transactional integrity under injected DB failures', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('webhook: failure mid-way rolls back state, invoice and event record; redelivery then succeeds', async () => {
    const id = await env.subscriptionIn('trialing');
    const evt = Evt.paymentSucceeded(id, 'inv_ext_1').withEventId('evt_atomic');
    const auditBefore = env.db.auditLog(id).length;

    env.failAuditWrites(1);
    const crashed = await env.webhooks.send(evt);
    expect(crashed.status).toBe(500);
    expect(env.db.subscription(id)!.status).toBe('trialing');
    expect(env.db.invoice('inv_ext_1')).toBeUndefined();
    expect(env.db.webhookEvent('evt_atomic')).toBeUndefined(); // event_id was NOT consumed
    expect(env.db.auditLog(id)).toHaveLength(auditBefore);
    await env.invariants.assertHolds(id);

    const retry = await env.webhooks.send(evt); // provider redelivers
    expect(retry.body.status).toBe('applied');
    expect(env.db.subscription(id)!.status).toBe('active');
    expect(env.db.webhookEvent('evt_atomic')).toMatchObject({ outcome: 'applied', deliveries: 1 });
    await env.invariants.assertHolds(id);
  });

  it('webhook: a failed-payment crash does not leave the retry counter incremented', async () => {
    const id = await env.subscriptionIn('past_due');
    env.failAuditWrites(1);
    expect((await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'))).status).toBe(500);
    expect(env.db.subscription(id)).toMatchObject({ status: 'past_due', failedRetries: 0 });
    expect(env.db.invoice('inv_ext_1')).toBeUndefined();
  });

  it('cancel: failure leaves the subscription untouched, retry works', async () => {
    const id = await env.subscriptionIn('active');
    env.failAuditWrites(1);
    expect((await env.api.cancel(id)).status).toBe(500);
    expect(env.db.subscription(id)!.status).toBe('active');
    expect((await env.api.cancel(id)).body.status).toBe('canceled');
    await env.invariants.assertHolds(id);
  });

  it('creation: failure persists nothing and never reaches the provider', async () => {
    env.failAuditWrites(1);
    const res = await env.api.createSubscription(Req.aSubscription().onPlan('basic').build());
    expect(res.status).toBe(500);
    expect(env.db.subscriptionCount()).toBe(0);
    expect(env.provider.callCount).toBe(0);
  });

  it('PROVIDER CHARGED BUT DB WRITE FAILED: no phantom state, no double charge, resolved by the success webhook', async () => {
    const id = await env.subscriptionIn('trialing');
    env.provider.willSucceed();
    env.failAuditWrites(1);
    const res = await env.api.runBilling(id);
    expect(res.status).toBe(500);

    // money may have moved, so the system remembers the provider reference but does not pretend it is paid
    const [invoice] = env.db.invoices(id);
    expect(invoice).toMatchObject({ status: 'pending', providerRef: expect.stringMatching(/^ch_/) });
    expect(env.db.subscription(id)!.status).toBe('trialing');
    await env.invariants.assertHolds(id);

    // a second billing run must NOT charge again while the first is unresolved
    const again = await env.api.runBilling(id);
    expect(again.status).toBe(409);
    expect(env.provider.callCount).toBe(1);

    // the provider's webhook for that same invoice heals the state
    await env.webhooks.send(Evt.paymentSucceeded(id, invoice!.id));
    expect(env.db.subscription(id)!.status).toBe('active');
    expect(env.db.invoices(id)).toHaveLength(1);
    expect(env.provider.callCount).toBe(1);
    await env.invariants.assertHolds(id);
  });
});
