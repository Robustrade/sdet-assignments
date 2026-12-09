import { BILLING_PERIOD_DAYS, findPlan, PLAN_CODES } from '../../src/domain/plans';

const DAY_MS = 24 * 60 * 60 * 1000;
const signup = new Date('2026-01-01T10:00:00.000Z');

describe('Plan strategies', () => {
  it('exposes exactly the two configured plans', () => {
    expect([...PLAN_CODES].sort()).toEqual(['basic', 'pro']);
  });

  it('returns undefined for an unknown plan (the API turns this into 422)', () => {
    expect(findPlan('enterprise')).toBeUndefined();
    expect(findPlan('')).toBeUndefined();
    expect(findPlan('BASIC')).toBeUndefined(); // codes are exact, no silent normalising
  });

  describe('basic: 14-day trial, then 999 USD cents per period', () => {
    const basic = findPlan('basic')!;

    it('has the configured price', () => {
      expect(basic.price).toEqual({ amount: 999, currency: 'USD' });
    });

    it('is not charged at signup; first charge is due when the trial ends', () => {
      expect(basic.chargesAtSignup).toBe(false);
      expect(basic.firstChargeAt(signup).getTime() - signup.getTime()).toBe(14 * DAY_MS);
    });
  });

  describe('pro: no trial, 4900 USD cents per period, charged at signup', () => {
    const pro = findPlan('pro')!;

    it('has the configured price', () => {
      expect(pro.price).toEqual({ amount: 4900, currency: 'USD' });
    });

    it('is charged immediately at signup', () => {
      expect(pro.chargesAtSignup).toBe(true);
      expect(pro.firstChargeAt(signup)).toEqual(signup);
    });
  });

  it.each(PLAN_CODES)('%s: a paid period lasts BILLING_PERIOD_DAYS and the next charge is due at its end', (code) => {
    const plan = findPlan(code)!;
    const start = new Date('2026-02-10T00:00:00.000Z');
    expect(plan.periodEnd(start).getTime() - start.getTime()).toBe(BILLING_PERIOD_DAYS * DAY_MS);
  });

  it('does not mutate the date passed in', () => {
    const input = new Date(signup);
    findPlan('basic')!.firstChargeAt(input);
    findPlan('pro')!.periodEnd(input);
    expect(input).toEqual(signup);
  });
});
