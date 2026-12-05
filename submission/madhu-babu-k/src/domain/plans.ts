export type PlanId = 'basic' | 'pro';

export interface Plan {
  id: PlanId;
  /** Minor units (A1). */
  amount: number;
  currency: 'USD';
  trialDays: number;
}

/** Fixed plan catalog, STRATEGY.md 4.1 (A2). */
export const PLANS: Readonly<Record<PlanId, Plan>> = {
  basic: { id: 'basic', amount: 999, currency: 'USD', trialDays: 0 },
  pro: { id: 'pro', amount: 2999, currency: 'USD', trialDays: 14 },
};

export function getPlan(id: string): Plan | undefined {
  return Object.hasOwn(PLANS, id) ? PLANS[id as PlanId] : undefined;
}
