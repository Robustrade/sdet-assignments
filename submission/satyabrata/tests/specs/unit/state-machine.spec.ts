import { describe, expect, it } from 'vitest';
import {
  InvalidTransitionError,
  LIFECYCLE_EVENTS,
  SUBSCRIPTION_STATUSES,
  SubscriptionStateMachine,
  TRANSITIONS,
  type LifecycleEvent,
  type SubscriptionStatus,
} from '../../../src/domain/state-machine';

/** The lifecycle diagram from the assignment, written independently of the implementation. */
const SPEC_DIAGRAM: [SubscriptionStatus, LifecycleEvent, SubscriptionStatus][] = [
  ['trialing', 'FIRST_CHARGE_SUCCEEDED', 'active'],
  ['trialing', 'FIRST_CHARGE_FAILED', 'past_due'],
  ['active', 'RENEWAL_CHARGE_FAILED', 'past_due'],
  ['past_due', 'RETRY_SUCCEEDED', 'active'],
  ['past_due', 'RETRIES_EXHAUSTED', 'canceled'],
  ['active', 'CANCEL_REQUESTED', 'canceled'],
  ['trialing', 'CANCEL_REQUESTED', 'canceled'],
];

describe('SubscriptionStateMachine (unit)', () => {
  it.each(SPEC_DIAGRAM)('%s --%s--> %s is allowed', (from, event, to) => {
    expect(SubscriptionStateMachine.canApply(from, event)).toBe(true);
    expect(SubscriptionStateMachine.next(from, event)).toBe(to);
  });

  it('allows exactly the transitions in the diagram — nothing more', () => {
    const implemented = SubscriptionStateMachine.validTransitions().map((t) => [t.from, t.event, t.to]);
    expect(implemented).toHaveLength(SPEC_DIAGRAM.length);
    expect(implemented).toEqual(expect.arrayContaining(SPEC_DIAGRAM));
  });

  // Exhaustive: every (state, event) pair not in the diagram must be rejected.
  const invalidPairs = SUBSCRIPTION_STATUSES.flatMap((from) =>
    LIFECYCLE_EVENTS.filter((event) => !SPEC_DIAGRAM.some(([f, e]) => f === from && e === event)).map(
      (event) => [from, event] as const,
    ),
  );

  it.each(invalidPairs)('%s --%s--> is rejected', (from, event) => {
    expect(SubscriptionStateMachine.canApply(from, event)).toBe(false);
    expect(() => SubscriptionStateMachine.next(from, event)).toThrow(InvalidTransitionError);
  });

  it('treats canceled as terminal', () => {
    expect(SubscriptionStateMachine.isTerminal('canceled')).toBe(true);
    for (const s of ['trialing', 'active', 'past_due'] as const) {
      expect(SubscriptionStateMachine.isTerminal(s)).toBe(false);
    }
  });

  it('cannot be mutated at runtime', () => {
    expect(Object.isFrozen(TRANSITIONS)).toBe(true);
    expect(Object.isFrozen(TRANSITIONS.canceled)).toBe(true);
    expect(() => {
      (TRANSITIONS.canceled as Record<string, string>).RETRY_SUCCEEDED = 'active';
    }).toThrow(TypeError);
  });
});
