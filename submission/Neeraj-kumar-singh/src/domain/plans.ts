export interface PlanDefinition {
  id: string;
  priceCents: number;
  currency: 'USD';
  trialDays: number;
}

/** Immutable value object for a plan's price, currency, and trial rules. */
export class Plan {
  constructor(private readonly definition: PlanDefinition) {}

  get id(): string {
    return this.definition.id;
  }

  get priceCents(): number {
    return this.definition.priceCents;
  }

  get currency(): 'USD' {
    return this.definition.currency;
  }

  get trialDays(): number {
    return this.definition.trialDays;
  }

  requiresImmediateCharge(): boolean {
    return this.definition.trialDays === 0;
  }
}

/** Factory for the plan catalog used by the fixture and the assertions. */
export class PlanCatalog {
  private constructor(private readonly plans: ReadonlyMap<string, Plan>) {}

  static createDefault(): PlanCatalog {
    const plans = [
      new Plan({ id: 'basic', priceCents: 1900, currency: 'USD', trialDays: 14 }),
      new Plan({ id: 'pro', priceCents: 4900, currency: 'USD', trialDays: 0 }),
    ];
    return new PlanCatalog(new Map(plans.map((plan) => [plan.id, plan])));
  }

  get(id: string): Plan | undefined {
    return this.plans.get(id);
  }

  list(): Plan[] {
    return [...this.plans.values()];
  }
}
