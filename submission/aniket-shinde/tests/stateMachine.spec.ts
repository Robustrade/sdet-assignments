import { describe, expect, it } from 'vitest';
import { InvalidTransitionError, Subscription, SubscriptionStateMachine, SubscriptionStatus, Trigger } from '../src/subscription';

// Independent copy of the spec's lifecycle diagram: the test must not just mirror the implementation table.
const VALID: [SubscriptionStatus, Trigger, SubscriptionStatus][] = [
  ['trialing', 'PAYMENT_SUCCEEDED', 'active'],
  ['trialing', 'PAYMENT_FAILED', 'past_due'],
  ['trialing', 'CANCEL', 'canceled'],
  ['active', 'PAYMENT_SUCCEEDED', 'active'], // renewal
  ['active', 'PAYMENT_FAILED', 'past_due'],
  ['active', 'CANCEL', 'canceled'],
  ['past_due', 'PAYMENT_SUCCEEDED', 'active'],
  ['past_due', 'PAYMENT_FAILED', 'past_due'], // failed retry
  ['past_due', 'RETRIES_EXHAUSTED', 'canceled'],
];
const STATUSES: SubscriptionStatus[] = ['trialing', 'active', 'past_due', 'canceled'];
const TRIGGERS: Trigger[] = ['PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'RETRIES_EXHAUSTED', 'CANCEL'];
const INVALID = STATUSES.flatMap((s) => TRIGGERS.map((t) => [s, t] as const))
  .filter(([s, t]) => !VALID.some(([vs, vt]) => vs === s && vt === t));

const subscriptionAt = (status: SubscriptionStatus) => {
  const sub = new Subscription('sub_x', 'cust_001', 'pro', 'pm_1', new Date(0), null);
  const path: Record<SubscriptionStatus, Trigger[]> = { trialing: [], active: ['PAYMENT_SUCCEEDED'], past_due: ['PAYMENT_FAILED'], canceled: ['CANCEL'] };
  path[status].forEach((t) => sub.apply(t));
  return sub;
};

describe('Subscription state machine (unit)', () => {
  it.each(VALID)('%s --%s--> %s', (from, trigger, to) => {
    const sub = subscriptionAt(from);
    expect(sub.apply(trigger)).toEqual({ from, to });
    expect(sub.status).toBe(to);
  });

  it.each(INVALID)('%s + %s is rejected and leaves status untouched', (from, trigger) => {
    const sub = subscriptionAt(from);
    expect(() => sub.apply(trigger)).toThrow(InvalidTransitionError);
    expect(sub.status).toBe(from);
  });

  it('covers the whole status x trigger matrix (valid + invalid = 16)', () => {
    expect(VALID.length + INVALID.length).toBe(STATUSES.length * TRIGGERS.length);
  });

  it('canceled is terminal: no trigger leaves it', () => {
    TRIGGERS.forEach((t) => expect(SubscriptionStateMachine.canApply('canceled', t)).toBe(false));
  });
});
