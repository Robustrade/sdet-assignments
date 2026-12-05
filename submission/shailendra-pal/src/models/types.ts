export enum SubscriptionStatus {
    TRIALING = 'trialing',
    ACTIVE = 'active',
    PAST_DUE = 'past_due',
    CANCELED = 'canceled'
}

export enum PaymentStatus {
    PENDING = 'pending',
    SUCCEEDED = 'succeeded',
    FAILED = 'failed',
    REFUNDED = 'refunded'
}

export enum InvoiceStatus {
    OPEN = 'open',
    PAID = 'paid',
    VOID = 'void'
}

export enum PlanType {
    BASIC = 'basic',
    PRO = 'pro'
}

export interface Subscription {
    id: string;
    customer_id: string;
    plan: PlanType;
    status: SubscriptionStatus;
    payment_method_id: string;
    trial_end: string | null;
    next_billing_date: string | null;
    failed_attempts: number;
    created_at: string;
    updated_at: string;
}

export interface Invoice {
    id: string;
    subscription_id: string;
    amount: number;
    currency: string;
    status: InvoiceStatus;
    created_at: string;
}

export interface Payment {
    id: string;
    invoice_id: string;
    provider_reference: string | null;
    idempotency_key: string;
    amount: number;
    currency: string;
    status: PaymentStatus;
    created_at: string;
}

export interface WebhookEvent {
    event_id: string;
    subscription_id: string;
    event_type: string;
    processing_status: string;
    processed_at: string;
}

export interface CreateSubscriptionRequest {
    customer_id: string;
    plan: PlanType;
    payment_method_id: string;
    trial?: boolean;
}

export const PLANS = {
    [PlanType.BASIC]: {
        amount: 1900,
        trialDays: 7,
        currency: 'USD'
    },
    [PlanType.PRO]: {
        amount: 4900,
        trialDays: 14,
        currency: 'USD'
    }
};

export const MAX_PAYMENT_ATTEMPTS = 3;

export enum SubscriptionEvent {
    PAYMENT_SUCCEEDED = 'payment.succeeded',
    PAYMENT_FAILED = 'payment.failed',
    RETRIES_EXHAUSTED = 'retries.exhausted',
    CANCEL = 'cancel'
}
