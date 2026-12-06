/**
 * PATTERN: Strategy (plan rules). Price/trial rules live here instead of
 * scattered `if (plan === 'pro')` branches in services.
 */
export interface Plan {
  id: string;
  priceCents: number;
  currency: string;
  trialDays: number;
}

export const PLANS: Readonly<Record<string, Plan>> = {
  basic: { id: 'basic', priceCents: 1900, currency: 'USD', trialDays: 0 },
  pro: { id: 'pro', priceCents: 4900, currency: 'USD', trialDays: 14 },
};

export function findPlan(id: string): Plan | undefined {
  // hasOwn guards against prototype keys such as "constructor".
  return Object.hasOwn(PLANS, id) ? PLANS[id] : undefined;
}
