import { beforeEach, describe, expect, it } from 'vitest';
import { SubscriptionRequestBuilder as Req } from './framework/builders';
import { TestEnvironment } from './framework/TestEnvironment';

describe('Duplicate API requests: POST /subscriptions with Idempotency-Key', () => {
  let env: TestEnvironment;
  beforeEach(() => { env = TestEnvironment.create(); });
  const basic = () => Req.aSubscription().onPlan('basic').build();

  it('same key + same body twice: one subscription, one charge, identical response, replay flagged', async () => {
    const first = await env.api.createSubscription(basic(), 'key-1');
    const second = await env.api.createSubscription(basic(), 'key-1');
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(env.db.subscriptionCount()).toBe(1);
    expect(env.provider.callCount).toBe(1);
    expect(env.db.invoices(first.body.id)).toHaveLength(1);
    await env.invariants.assertHolds(first.body.id);
  });

  it('different keys are different requests', async () => {
    const a = await env.api.createSubscription(basic(), 'key-a');
    const b = await env.api.createSubscription(basic(), 'key-b');
    expect(a.body.id).not.toBe(b.body.id);
    expect(env.provider.callCount).toBe(2);
  });

  it('without a key requests are NOT deduplicated (documented behaviour)', async () => {
    await env.api.createSubscription(basic());
    await env.api.createSubscription(basic());
    expect(env.db.subscriptionCount()).toBe(2);
  });

  it('same key with a different body -> 422, nothing new created or charged', async () => {
    await env.api.createSubscription(basic(), 'key-1');
    const res = await env.api.createSubscription(Req.aSubscription().onPlan('pro').build(), 'key-1');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('idempotency_key_reuse');
    expect(env.db.subscriptionCount()).toBe(1);
    expect(env.provider.callCount).toBe(1);
  });

  it('a failed (invalid) attempt does not poison the key', async () => {
    const bad = await env.api.createSubscription(Req.aSubscription().onPlan('nope').build(), 'key-1');
    expect(bad.status).toBe(422);
    const good = await env.api.createSubscription(Req.aSubscription().onPlan('pro').build(), 'key-1');
    expect(good.status).toBe(201);
    expect(env.db.subscriptionCount()).toBe(1);
  });

  it('replay returns the ORIGINAL response even after the subscription changed', async () => {
    const first = await env.api.createSubscription(basic(), 'key-1');
    await env.api.cancel(first.body.id);
    const replay = await env.api.createSubscription(basic(), 'key-1');
    expect(replay.body.status).toBe('active'); // original snapshot
    expect((await env.api.getSubscription(first.body.id)).body.status).toBe('canceled'); // GET is the source of truth
    expect(env.db.subscriptionCount()).toBe(1);
  });

  it('BONUS: 3 parallel requests with the same key create ONE subscription and charge ONCE', async () => {
    env.provider.delayMs = 30;
    const results = await Promise.all([1, 2, 3].map(() => env.api.createSubscription(basic(), 'key-par')));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(env.db.subscriptionCount()).toBe(1);
    expect(env.provider.callCount).toBe(1);
    expect(results.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(2);
  });
});
