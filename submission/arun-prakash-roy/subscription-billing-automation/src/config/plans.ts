import type { Plan, PlanName } from "../types/billing.types.js";

export const PLANS: Record<PlanName, Plan> = {
  basic: {
    name: "basic",
    amount: 1900,
    currency: "USD",
    trialDays: 14,
  },
  pro: {
    name: "pro",
    amount: 4900,
    currency: "USD",
    trialDays: 0,
  },
};
