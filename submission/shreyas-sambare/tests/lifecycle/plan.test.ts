import { describe, it, expect } from 'vitest';
import { getPlan } from '../../src/models/plan';

describe('Plan Configuration', () => {
  it('should return basic plan details', () => {
    const plan = getPlan('basic');

    expect(plan.amount).toBe(1000);
    expect(plan.currency).toBe('INR');
    expect(plan.trialDays).toBe(14);
  });

  it('should return premium plan details', () => {
    const plan = getPlan('premium');

    expect(plan.amount).toBe(2000);
    expect(plan.currency).toBe('INR');
    expect(plan.trialDays).toBe(7);
  });

  it('should reject an invalid plan', () => {
    expect(() => getPlan('invalid'))
      .toThrow('Invalid plan: invalid');
  });
});