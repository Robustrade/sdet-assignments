import { beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder as Req, WebhookEventBuilder as Evt } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('End-to-end journeys (API -> service -> DB -> provider mock), invariants checked after every step', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });

  it('journey A: provider-driven full life: trial -> decline -> retry -> active -> renewal -> failure -> dunning -> canceled -> stray webhook', async () => {
    const created = await env.api.createSubscription(Req.aSubscription().onPlan('pro').build());
    const id: string = created.body.id;
    const step = async (expected: string, outcome?: 'willSucceed' | 'willDecline') => {
      if (outcome) env.provider[outcome]();
      const res = await env.api.runBilling(id);
      expect(res.body.status).toBe(expected);
      await env.invariants.assertHolds(id);
    };

    expect(created.body.status).toBe('trialing');
    await env.invariants.assertHolds(id);
    await step('past_due', 'willDecline');   // trial ends, first charge fails
    await step('past_due', 'willDecline');   // retry 1 fails
    await step('active', 'willSucceed');     // retry 2 succeeds
    await step('active', 'willSucceed');     // renewal
    await step('past_due', 'willDecline');   // recurring charge fails
    await step('past_due', 'willDecline');   // retry 1
    await step('past_due', 'willDecline');   // retry 2
    await step('canceled', 'willDecline');   // retry 3 -> exhausted

    // stray success after cancellation
    const stray = await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_late'));
    expect(stray.body.status).toBe('ignored');
    expect((await env.api.runBilling(id)).status).toBe(409);
    await env.invariants.assertHolds(id);

    expect(env.provider.callCount).toBe(8);
    expect(env.db.invoices(id)).toHaveLength(8); // exactly one invoice per genuine attempt
    expect(env.db.invoices(id).filter((i) => i.status === 'paid')).toHaveLength(2);
    expect(env.db.invoice('inv_ext_late')).toBeUndefined();
  });

  it('journey B: webhook-driven life incl. duplicates, out-of-order and post-cancel events; provider never called', async () => {
    const id = (await env.api.createSubscription(Req.aSubscription().onPlan('pro').build())).body.id;
    const check = async (status: string) => { expect(env.db.subscription(id)!.status).toBe(status); await env.invariants.assertHolds(id); };

    await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_1'));                       await check('past_due');
    const ok = Evt.paymentSucceeded(id, 'inv_ext_2');
    await env.webhooks.send(ok);                                                        await check('active');
    expect((await env.webhooks.send(ok)).body.status).toBe('duplicate');                await check('active');
    expect((await env.webhooks.send(Evt.paymentFailed(id, 'inv_ext_2'))).body.status).toBe('ignored'); await check('active');
    expect((await env.api.cancel(id)).body.status).toBe('canceled');                    await check('canceled');
    expect((await env.webhooks.send(Evt.paymentSucceeded(id, 'inv_ext_3'))).body.status).toBe('ignored'); await check('canceled');

    expect(env.provider.callCount).toBe(0);
    expect(env.db.invoices(id).map((i) => i.id)).toEqual(['inv_ext_1', 'inv_ext_2']);
    expect(env.db.webhookEvents().map((e) => e.outcome)).toEqual(['applied', 'applied', 'ignored', 'ignored']);
  });

  it('journey C: subscriptions are isolated from each other', async () => {
    const a = (await env.api.createSubscription(Req.aSubscription().forCustomer('cust_001').build())).body.id;
    const b = (await env.api.createSubscription(Req.aSubscription().forCustomer('cust_002').build())).body.id;
    await env.webhooks.send(Evt.paymentSucceeded(a, 'inv_ext_1'));
    await env.api.cancel(b);
    expect(env.db.subscription(a)!.status).toBe('active');
    expect(env.db.subscription(b)!.status).toBe('canceled');
    expect(env.db.invoices(b)).toHaveLength(0);
    await env.invariants.assertHolds(a); await env.invariants.assertHolds(b);
  });

  it('test isolation: a fresh environment starts empty', () => {
    expect(env.db.subscriptionCount()).toBe(0);
    expect(env.db.webhookEvents()).toHaveLength(0);
    expect(env.provider.callCount).toBe(0);
  });
});
