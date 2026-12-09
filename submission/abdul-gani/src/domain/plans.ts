/**
 * Plan rules as interchangeable strategies (Strategy pattern).
 *
 * Billing code asks the plan "when is the first charge?" and "how much?" instead of
 * branching on `if (plan === 'pro')`. Adding a plan means adding one line to PLANS.
 */

/** A month is simplified to 30 days (documented assumption; proration is out of scope). */
export const BILLING_PERIOD_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Money {
  readonly amount: number; // integer minor units (cents)
  readonly currency: 'USD';
}

export interface PlanStrategy {
  readonly code: string;
  readonly price: Money;
  /** True when the plan is billed in the same request that creates the subscription. */
  readonly chargesAtSignup: boolean;
  /** When the first charge is due (= trial end for trial plans). */
  firstChargeAt(signupAt: Date): Date;
  /** End of a paid period that starts at `periodStart`; the next charge is due then. */
  periodEnd(periodStart: Date): Date;
}

const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS);

abstract class BasePlan implements PlanStrategy {
  abstract readonly chargesAtSignup: boolean;

  constructor(
    readonly code: string,
    readonly price: Money,
  ) {}

  abstract firstChargeAt(signupAt: Date): Date;

  periodEnd(periodStart: Date): Date {
    return addDays(periodStart, BILLING_PERIOD_DAYS);
  }
}

/** Free trial first; the first charge happens when the trial ends. */
export class TrialPlan extends BasePlan {
  readonly chargesAtSignup = false;

  constructor(code: string, price: Money, readonly trialDays: number) {
    super(code, price);
  }

  firstChargeAt(signupAt: Date): Date {
    return addDays(signupAt, this.trialDays);
  }
}

/** No trial; the customer is charged when the subscription is created. */
export class ImmediateChargePlan extends BasePlan {
  readonly chargesAtSignup = true;

  firstChargeAt(signupAt: Date): Date {
    return new Date(signupAt.getTime());
  }
}

const PLANS: Readonly<Record<string, PlanStrategy>> = Object.freeze({
  basic: new TrialPlan('basic', { amount: 999, currency: 'USD' }, 14),
  pro: new ImmediateChargePlan('pro', { amount: 4900, currency: 'USD' }),
});

export const PLAN_CODES: readonly string[] = Object.freeze(Object.keys(PLANS));

export function findPlan(code: string): PlanStrategy | undefined {
  return Object.prototype.hasOwnProperty.call(PLANS, code) ? PLANS[code] : undefined;
}
