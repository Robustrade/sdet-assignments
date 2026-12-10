export type PlanName = 'basic' | 'pro';

export interface PlanConfig {
  priceCents: number;
  currency: string;
  /** 0 = charged immediately at creation. */
  trialDays: number;
}

export const PLANS: Readonly<Record<PlanName, PlanConfig>> = {
  basic: { priceCents: 1900, currency: 'USD', trialDays: 0 },
  pro: { priceCents: 4900, currency: 'USD', trialDays: 14 },
};

export function findPlan(name: unknown): (PlanConfig & { name: PlanName }) | undefined {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(PLANS, name)) return undefined;
  return { name: name as PlanName, ...PLANS[name as PlanName] };
}
