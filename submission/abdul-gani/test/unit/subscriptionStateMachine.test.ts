import {
  ALL_EVENTS,
  ALL_STATUSES,
  InvalidTransitionError,
  LifecycleEvent,
  SubscriptionStatus,
  TRANSITIONS,
  canTransition,
  nextStatus,
} from '../../src/domain/subscriptionStateMachine';

/** The 7 transitions exactly as listed in the assignment. */
const SPEC: Array<[SubscriptionStatus, LifecycleEvent, SubscriptionStatus]> = [
  ['trialing', 'FIRST_CHARGE_SUCCEEDED', 'active'],
  ['trialing', 'FIRST_CHARGE_FAILED', 'past_due'],
  ['active', 'RECURRING_CHARGE_FAILED', 'past_due'],
  ['past_due', 'RETRY_SUCCEEDED', 'active'],
  ['past_due', 'RETRIES_EXHAUSTED', 'canceled'],
  ['active', 'CANCEL_REQUESTED', 'canceled'],
  ['trialing', 'CANCEL_REQUESTED', 'canceled'],
];

describe('Subscription state machine', () => {
  describe('valid transitions', () => {
    it.each(SPEC)('%s --%s--> %s', (from, event, to) => {
      expect(canTransition(from, event)).toBe(true);
      expect(nextStatus(from, event)).toBe(to);
    });

    it('the transition table contains exactly the 7 specified transitions, nothing more', () => {
      expect(TRANSITIONS).toHaveLength(SPEC.length);
      expect(TRANSITIONS.map((t) => [t.from, t.event, t.to])).toEqual(expect.arrayContaining(SPEC));
    });
  });

  describe('invalid transitions', () => {
    const specKeys = new Set(SPEC.map(([from, event]) => `${from}:${event}`));
    const invalid = ALL_STATUSES.flatMap((from) =>
      ALL_EVENTS.filter((event) => !specKeys.has(`${from}:${event}`)).map(
        (event) => [from, event] as [SubscriptionStatus, LifecycleEvent],
      ),
    );

    it('every (state, event) pair outside the spec is rejected', () => {
      // 4 states x 6 events = 24 pairs, 7 valid => 17 invalid
      expect(invalid).toHaveLength(17);
      for (const [from, event] of invalid) {
        expect(canTransition(from, event)).toBe(false);
        expect(() => nextStatus(from, event)).toThrow(InvalidTransitionError);
      }
    });

    it('canceled is terminal: no event leaves it', () => {
      for (const event of ALL_EVENTS) {
        expect(canTransition('canceled', event)).toBe(false);
      }
    });

    it('a late payment success cannot reactivate a canceled subscription', () => {
      expect(() => nextStatus('canceled', 'RETRY_SUCCEEDED')).toThrow(InvalidTransitionError);
      expect(() => nextStatus('canceled', 'FIRST_CHARGE_SUCCEEDED')).toThrow(InvalidTransitionError);
    });

    it('the error names the rejected move, so failures are easy to read', () => {
      expect(() => nextStatus('canceled', 'CANCEL_REQUESTED')).toThrow(
        'Invalid transition: canceled --CANCEL_REQUESTED-->',
      );
    });
  });

  it('the table cannot be changed at runtime', () => {
    expect(Object.isFrozen(TRANSITIONS)).toBe(true);
    expect(Object.isFrozen(TRANSITIONS[0])).toBe(true);
  });
});
