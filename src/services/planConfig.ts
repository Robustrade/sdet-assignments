export interface PlanConfig {
  priceCents: number;
  trialDays: number;
}

export const plans: Record<string, PlanConfig> = {
  basic: {
    priceCents: 99900,
    trialDays: 7,
  },
  pro: {
    priceCents: 299900,
    trialDays: 14,
  },
};

export function getPlanConfig(plan: string): PlanConfig | undefined {
  return plans[plan];
}