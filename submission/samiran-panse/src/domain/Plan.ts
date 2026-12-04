export type PlanName = "basic" | "pro";

export interface Plan {
  name: PlanName;
  price: number;
  currency: string;
  trialDays: number;
  chargeImmediately: boolean;
}

export const PLANS: Record<PlanName, Plan> = {
  basic: {
    name: "basic",
    price: 1900,
    currency: "USD",
    trialDays: 7,
    chargeImmediately: false,
  },
  pro: {
    name: "pro",
    price: 4900,
    currency: "USD",
    trialDays: 14,
    chargeImmediately: false,
  },
};

export class PlanFactory {
  static getPlan(name: string): Plan {
    const plan = PLANS[name as PlanName];

    if (!plan) {
      throw new Error(`Unknown plan: ${name}`);
    }

    return { ...plan };
  }
}