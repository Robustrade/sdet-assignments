import { describe, expect, it } from 'vitest';
import { InvalidTransitionError, SubscriptionLifecycle, type LifecycleTrigger } from '../../../src/domain/lifecycle';
import type { SubscriptionStatus } from '../../../src/domain/types';

// Expected table written out again by hand, straight from the assignment diagram
// (+ the two documented self-loops). If someone edits the table in src, this fails.
const EXPECTED: Array<[SubscriptionStatus, LifecycleTrigger, SubscriptionStatus]> = [
  ['trialing', 'charge_succeeded', 'active'],
  ['trialing', 'charge_failed', 'past_due'],
  ['trialing', 'cancel', 'canceled'],
  ['active', 'charge_failed', 'past_due'],
  ['active', 'cancel', 'canceled'],
  ['active', 'charge_succeeded', 'active'],
  ['past_due', 'charge_succeeded', 'active'],
  ['past_due', 'retries_exhausted', 'canceled'],
  ['past_due', 'charge_failed', 'past_due'],
];

describe('lifecycle transition table', () => {
  it.each(EXPECTED)('%s --%s--> %s', (from, trigger, to) => {
    expect(SubscriptionLifecycle.next(from, trigger)).toBe(to);
  });

  const allowed = new Set(EXPECTED.map(([from, trigger]) => `${from}:${trigger}`));
  const forbidden = SubscriptionLifecycle.allStatuses()
    .flatMap((from) => SubscriptionLifecycle.allTriggers().map((trigger) => [from, trigger] as const))
    .filter(([from, trigger]) => !allowed.has(`${from}:${trigger}`));

  it.each(forbidden)('rejects %s --%s-->', (from, trigger) => {
    expect(() => SubscriptionLifecycle.next(from, trigger)).toThrow(InvalidTransitionError);
  });

  it('canceled is terminal', () => {
    for (const trigger of SubscriptionLifecycle.allTriggers()) {
      expect(SubscriptionLifecycle.canApply('canceled', trigger)).toBe(false);
    }
  });
});
