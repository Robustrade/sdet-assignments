import { PlanType } from './types';

export interface PlanConfig {
  name: PlanType;
  priceCents: number;
  currency: string;
  trialDays: number;
}

export interface PlanStrategy {
  getConfig(): PlanConfig;
  requiresImmediateCharge(): boolean;
}

class BasicPlanStrategy implements PlanStrategy {
  getConfig(): PlanConfig {
    return { name: 'basic', priceCents: 1900, currency: 'USD', trialDays: 14 };
  }

  requiresImmediateCharge(): boolean {
    return false;
  }
}

class ProPlanStrategy implements PlanStrategy {
  getConfig(): PlanConfig {
    return { name: 'pro', priceCents: 4900, currency: 'USD', trialDays: 0 };
  }

  requiresImmediateCharge(): boolean {
    return true;
  }
}

export class PlanStrategyFactory {
  private static strategies: Record<string, PlanStrategy> = {
    basic: new BasicPlanStrategy(),
    pro: new ProPlanStrategy(),
  };

  static resolve(plan: string): PlanStrategy {
    const strategy = this.strategies[plan];
    if (!strategy) {
      throw new DomainValidationError(`Unsupported plan: ${plan}`);
    }
    return strategy;
  }
}

export class DomainValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainValidationError';
  }
}