export interface Plan {
  id: string;
  name: string;
  amount: number;
  currency: string;
  trialDays: number;
}

export const plans: Record<string, Plan> = {
  basic: {
    id: 'basic',
    name: 'Basic Plan',
    amount: 1000,
    currency: 'INR',
    trialDays: 14
  },
  premium: {
    id: 'premium',
    name: 'Premium Plan',
    amount: 2000,
    currency: 'INR',
    trialDays: 7
  }
};

export function getPlan(planId: string): Plan {
  const plan = plans[planId];

  if (!plan) {
    throw new Error(`Invalid plan: ${planId}`);
  }

  return plan;
}