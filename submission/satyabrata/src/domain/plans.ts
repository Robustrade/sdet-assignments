/**
 * Plan pricing & trial rules — Strategy pattern.
 *
 * Creation (trial end date, "charge now?") and billing (invoice amount, period length) both ask
 * the same PlanPolicy object, so price/trial rules cannot drift between the two code paths and
 * there is no `if (plan === 'pro')` branching anywhere else.
 */
import { addDays } from '../shared/time';

export type PlanId = 'basic' | 'pro';

export interface PlanPolicy {
  readonly id: PlanId;
  readonly priceCents: number;
  readonly currency: 'USD';
  readonly trialDays: number;
  readonly billingPeriodDays: number;
  /** Plans without a trial are charged in the creation request. */
  chargesImmediately(): boolean;
  trialEndsAt(createdAt: Date): Date;
  periodEndFrom(periodStart: Date): Date;
}

abstract class MonthlyPlan implements PlanPolicy {
  abstract readonly id: PlanId;
  abstract readonly priceCents: number;
  abstract readonly trialDays: number;
  readonly currency = 'USD' as const;
  readonly billingPeriodDays = 30;

  chargesImmediately(): boolean {
    return this.trialDays === 0;
  }

  trialEndsAt(createdAt: Date): Date {
    return addDays(createdAt, this.trialDays);
  }

  periodEndFrom(periodStart: Date): Date {
    return addDays(periodStart, this.billingPeriodDays);
  }
}

export class BasicPlan extends MonthlyPlan {
  readonly id = 'basic' as const;
  readonly priceCents = 1900;
  readonly trialDays = 14;
}

export class ProPlan extends MonthlyPlan {
  readonly id = 'pro' as const;
  readonly priceCents = 4900;
  readonly trialDays = 0;
}

export class PlanCatalog {
  private readonly plans: ReadonlyMap<string, PlanPolicy>;

  constructor(plans: PlanPolicy[] = [new BasicPlan(), new ProPlan()]) {
    this.plans = new Map(plans.map((p) => [p.id, p]));
  }

  find(id: string): PlanPolicy | undefined {
    return this.plans.get(id);
  }

  get(id: string): PlanPolicy {
    const plan = this.find(id);
    if (!plan) throw new Error(`Unknown plan '${id}'`);
    return plan;
  }
}
