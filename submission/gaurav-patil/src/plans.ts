export type PlanId = 'basic' | 'pro';

export interface PlanConfig {
  id: PlanId;
  amount: number;
  currency: 'USD';
  trialDays: number;
}

export const PLANS: Record<PlanId, PlanConfig> = {
  basic: { id: 'basic', amount: 1900, currency: 'USD', trialDays: 7 },
  pro: { id: 'pro', amount: 4900, currency: 'USD', trialDays: 0 },
};

export function isPlanId(value: unknown): value is PlanId {
  return value === 'basic' || value === 'pro';
}