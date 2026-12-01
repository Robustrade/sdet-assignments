
export type SubscriptionStatus =
    | 'trialing'
    | 'active'
    | 'past_due'
    | 'canceled';

export type SubscriptionPlan = 'basic' | 'pro';

export type SubscriptionEvent =
    | 'payment.succeeded'
    | 'payment.failed'
    | 'retries.exhausted'
    | 'customer.canceled';

export interface Subscription {
    id: string;
    customerId: string;
    plan: SubscriptionPlan;
    paymentMethodId: string;
    status: SubscriptionStatus;
    createdAt: Date;
    updatedAt: Date;
}
