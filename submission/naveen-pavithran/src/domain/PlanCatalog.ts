
import type { SubscriptionPlan } from './Subscription';

export interface PlanConfig {
    amount: number;
    currency: string;
    trialDays: number;
}

export const PLAN_CATALOG: Record<SubscriptionPlan, PlanConfig> = {
    basic: {
        amount: 999,
        currency: 'USD',
        trialDays: 7
    },
    pro: {
        amount: 4900,
        currency: 'USD',
        trialDays: 14
    }
};
