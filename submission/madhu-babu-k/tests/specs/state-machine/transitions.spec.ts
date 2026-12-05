import {
  ALL_STATUSES,
  IllegalTransitionError,
  TRANSITIONS,
  transition,
  type FromStatus,
  type SubscriptionStatus,
} from '../../../src/domain/subscriptionStateMachine';

// Expected table, copied independently from STRATEGY.md 4.2 so the test does not trust the source.
const EXPECTED: Array<[FromStatus, SubscriptionStatus]> = [
  [null, 'trialing'],
  [null, 'active'],
  [null, 'past_due'],
  ['trialing', 'active'],
  ['trialing', 'past_due'],
  ['trialing', 'canceled'],
  ['active', 'past_due'],
  ['active', 'canceled'],
  ['past_due', 'active'],
  ['past_due', 'canceled'],
];

const FROM_STATES: FromStatus[] = [null, ...ALL_STATUSES];
const isExpected = (from: FromStatus, to: SubscriptionStatus) =>
  EXPECTED.some(([f, t]) => f === from && t === to);

const invalidPairs = FROM_STATES.flatMap((from) =>
  ALL_STATUSES.filter((to) => !isExpected(from, to)).map((to) => [from, to] as const),
);

describe('subscription state machine', () => {
  it('source table matches STRATEGY.md 4.2 exactly', () => {
    expect(TRANSITIONS.map((t) => [t.from, t.to])).toEqual(EXPECTED);
  });

  it.each(EXPECTED)('allows %s -> %s', (from, to) => {
    expect(transition(from, to)).toBe(to);
  });

  it.each(invalidPairs)('rejects %s -> %s with IllegalTransitionError', (from, to) => {
    expect(() => transition(from, to)).toThrow(IllegalTransitionError);
  });

  it('covers all 20 from/to pairs (10 valid + 10 invalid)', () => {
    expect(EXPECTED.length + invalidPairs.length).toBe(FROM_STATES.length * ALL_STATUSES.length);
    expect(invalidPairs).toHaveLength(10);
  });

  it('canceled is terminal', () => {
    for (const to of ALL_STATUSES) {
      expect(() => transition('canceled', to)).toThrow(IllegalTransitionError);
    }
  });

  it('error carries from and to', () => {
    try {
      transition('canceled', 'active');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(IllegalTransitionError);
      expect(e).toMatchObject({ from: 'canceled', to: 'active' });
      expect((e as Error).message).toContain('canceled -> active');
    }
  });
});
