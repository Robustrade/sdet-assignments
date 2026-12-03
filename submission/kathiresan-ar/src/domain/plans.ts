import { addDays } from './clock';

export type PlanName = 'basic' | 'pro';

export interface Money {
  amount: number; // minor units (cents)
  currency: 'USD';
}

export type Onboarding =
  | { kind: 'trial'; trialEndsAt: Date }
  | { kind: 'charge_now' };

/**
 * Strategy: each plan decides how a new subscription starts and when it bills next.
 * The service never branches on the plan name.
 */
export interface PlanPolicy {
  readonly name: PlanName;
  readonly price: Money;
  onboard(now: Date): Onboarding;
  nextBillingAfter(paidAt: Date): Date;
}

const BILLING_PERIOD_DAYS = 30;

export class ChargeUpfrontPlan implements PlanPolicy {
  constructor(
    readonly name: PlanName,
    readonly price: Money,
  ) {}

  onboard(): Onboarding {
    return { kind: 'charge_now' };
  }

  nextBillingAfter(paidAt: Date): Date {
    return addDays(paidAt, BILLING_PERIOD_DAYS);
  }
}

export class TrialFirstPlan implements PlanPolicy {
  constructor(
    readonly name: PlanName,
    readonly price: Money,
    readonly trialDays: number,
  ) {}

  onboard(now: Date): Onboarding {
    return { kind: 'trial', trialEndsAt: addDays(now, this.trialDays) };
  }

  nextBillingAfter(paidAt: Date): Date {
    return addDays(paidAt, BILLING_PERIOD_DAYS);
  }
}

export class PlanCatalog {
  private readonly plans = new Map<string, PlanPolicy>();

  constructor(plans: PlanPolicy[]) {
    plans.forEach((p) => this.plans.set(p.name, p));
  }

  static default(): PlanCatalog {
    return new PlanCatalog([
      new ChargeUpfrontPlan('basic', { amount: 1900, currency: 'USD' }),
      new TrialFirstPlan('pro', { amount: 4900, currency: 'USD' }, 14),
    ]);
  }

  find(name: string): PlanPolicy | undefined {
    return this.plans.get(name);
  }

  get(name: string): PlanPolicy {
    const plan = this.find(name);
    if (!plan) throw new Error(`plan not configured: ${name}`);
    return plan;
  }
}
