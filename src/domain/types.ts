// Shared domain contracts used by the service, API, adapters and tests.
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type PlanCode = 'basic' | 'pro';
export type PaymentOutcome = 'success' | 'decline' | 'timeout';
export interface Customer {
    id: string;
    email: string;
}
export interface Plan {
    code: PlanCode;
    amount: number;
    currency: string;
    trialDays: number;
    chargeImmediately: boolean;
}
export interface Subscription {
    id: string;
    customerId: string;
    plan: PlanCode;
    paymentMethodId: string;
    status: SubscriptionStatus;
    createdAt: string;
    updatedAt: string;
}
export interface Invoice {
    id: string;
    subscriptionId: string;
    amount: number;
    currency: string;
    status: 'paid' | 'failed' | 'refunded';
    providerReference?: string;
    createdAt: string;
}
export interface WebhookEvent {
    eventId: string;
    type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded';
    subscriptionId: string;
    invoiceId: string;
    amount: number;
    currency: string;
}
export interface AuditEntry {
    id: string;
    subscriptionId: string;
    from: SubscriptionStatus;
    to: SubscriptionStatus;
    reason: string;
    createdAt: string;
}
export interface ProviderCharge {
    customerId: string;
    paymentMethodId: string;
    amount: number;
    currency: string;
    idempotencyKey: string;
}
