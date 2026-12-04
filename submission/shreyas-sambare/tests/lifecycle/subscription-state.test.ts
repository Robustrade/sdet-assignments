import { describe, it, expect } from 'vitest';
import {
  transitionSubscription,
  type SubscriptionStatus
} from '../../src/states/subscription-state';

const validTransitions: [SubscriptionStatus, SubscriptionStatus][] = [
  ['trialing', 'active'],
  ['trialing', 'past_due'],
  ['active', 'past_due'],
  ['active', 'canceled'],
  ['past_due', 'active'],
  ['past_due', 'canceled'],
  ['trialing', 'canceled']
];

const invalidTransitions: [SubscriptionStatus, SubscriptionStatus][] = [
  ['active', 'trialing'],
  ['canceled', 'active'],
  ['canceled', 'past_due'],
  ['past_due', 'trialing']
];

describe('Subscription State Machine', () => {
  it.each(validTransitions)(
    'should allow %s -> %s',
    (current, next) => {
      expect(transitionSubscription(current, next)).toBe(next);
    }
  );

  it.each(invalidTransitions)(
    'should reject %s -> %s',
    (current, next) => {
      expect(() => transitionSubscription(current, next))
        .toThrow('Invalid subscription transition');
    }
  );
});