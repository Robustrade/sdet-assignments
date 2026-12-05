import { PLANS, getPlan } from '../../../src/domain/plans';

describe('plan catalog (STRATEGY.md 4.1)', () => {
  it.each([
    ['basic', 999, 0],
    ['pro', 2999, 14],
  ] as const)('%s costs %i USD minor units with a %i-day trial', (id, amount, trialDays) => {
    expect(getPlan(id)).toEqual({ id, amount, currency: 'USD', trialDays });
  });

  it('has exactly the two plans', () => {
    expect(Object.keys(PLANS).sort()).toEqual(['basic', 'pro']);
  });

  it('returns undefined for an unknown plan', () => {
    expect(getPlan('enterprise')).toBeUndefined();
    expect(getPlan('toString')).toBeUndefined();
  });
});
