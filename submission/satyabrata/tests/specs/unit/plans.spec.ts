import { describe, expect, it } from 'vitest';
import { BasicPlan, PlanCatalog, ProPlan } from '../../../src/domain/plans';

describe('Plan policies (unit)', () => {
  const start = new Date('2026-01-01T00:00:00.000Z');

  it('basic: $19.00, 14-day trial, not charged at creation', () => {
    const plan = new BasicPlan();
    expect(plan.priceCents).toBe(1900);
    expect(plan.chargesImmediately()).toBe(false);
    expect(plan.trialEndsAt(start).toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });

  it('pro: $49.00, no trial, charged at creation', () => {
    const plan = new ProPlan();
    expect(plan.priceCents).toBe(4900);
    expect(plan.chargesImmediately()).toBe(true);
    expect(plan.trialEndsAt(start).toISOString()).toBe(start.toISOString());
  });

  it('bills 30-day periods', () => {
    expect(new BasicPlan().periodEndFrom(start).toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });

  it('catalog resolves known plans and rejects unknown ones', () => {
    const catalog = new PlanCatalog();
    expect(catalog.find('pro')).toBeInstanceOf(ProPlan);
    expect(catalog.find('enterprise')).toBeUndefined();
    expect(() => catalog.get('enterprise')).toThrow(/Unknown plan/);
  });
});
