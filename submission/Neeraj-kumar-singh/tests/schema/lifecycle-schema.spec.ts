import { describe, expect, it } from 'vitest';
import { PlanCatalog } from '../../src/domain/plans.js';
import {
  InvalidTransitionError,
  REQUIRED_LIFECYCLE_EDGES,
  SubscriptionStateMachine,
} from '../../src/domain/subscription-state-machine.js';

describe('lifecycle schema', () => {
  const machine = new SubscriptionStateMachine();

  it('allows every transition in the assignment diagram', () => {
    expect(REQUIRED_LIFECYCLE_EDGES).toHaveLength(7);
    for (const [from, trigger, to] of REQUIRED_LIFECYCLE_EDGES) {
      expect(machine.next(from, trigger)).toBe(to);
    }
  });

  it('rejects canceled to active and past_due API cancel at the table', () => {
    expect(() => machine.next('canceled', 'payment_succeeded')).toThrow(InvalidTransitionError);
    expect(() => machine.next('past_due', 'cancel')).toThrow(InvalidTransitionError);
    expect(machine.can('canceled', 'payment_succeeded')).toBe(false);
    expect(machine.can('past_due', 'cancel')).toBe(false);
  });

  it('keeps plan price and trial length on the plan objects', () => {
    const catalog = PlanCatalog.createDefault();
    const basic = catalog.get('basic');
    const pro = catalog.get('pro');
    expect(basic?.priceCents).toBe(1900);
    expect(basic?.trialDays).toBe(14);
    expect(basic?.requiresImmediateCharge()).toBe(false);
    expect(pro?.priceCents).toBe(4900);
    expect(pro?.trialDays).toBe(0);
    expect(pro?.requiresImmediateCharge()).toBe(true);
  });
});
