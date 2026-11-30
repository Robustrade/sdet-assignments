export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const INVOICE_STATUSES = ['succeeded', 'failed'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const WEBHOOK_EVENT_TYPES = ['payment.succeeded', 'payment.failed', 'payment.refunded'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export type TransitionTrigger =
  | 'trial_charge_succeeded'
  | 'trial_charge_failed'
  | 'recurring_charge_failed'
  | 'retry_charge_succeeded'
  | 'retries_exhausted'
  | 'cancel'
  | 'payment_succeeded'
  | 'payment_failed';

export type WebhookOutcome = 'applied' | 'ignored' | 'stale';

export interface Customer {
  id: string;
  paymentMethodIds: string[];
}

export interface Subscription {
  id: string;
  customerId: string;
  planId: string;
  paymentMethodId: string;
  status: SubscriptionStatus;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Invoice {
  id: string;
  subscriptionId: string;
  amountCents: number;
  currency: 'USD';
  status: InvoiceStatus;
  refunded: boolean;
  providerRef: string | null;
  createdAt: string;
}

export interface WebhookEventRecord {
  eventId: string;
  type: WebhookEventType;
  subscriptionId: string;
  invoiceId: string;
  fingerprint: string;
  outcome: WebhookOutcome;
  deliveryCount: number;
  receivedAt: string;
}

export interface AuditEvent {
  id: string;
  subscriptionId: string;
  kind: string;
  fromStatus: SubscriptionStatus | null;
  toStatus: SubscriptionStatus | null;
  detail: string;
  at: string;
}

export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amountCents: number;
  currency: 'USD';
  subscriptionId: string;
  idempotencyKey: string;
}

export type ChargeResult =
  | { outcome: 'succeeded'; providerRef: string }
  | { outcome: 'declined'; providerRef: string; reason: string }
  | { outcome: 'timeout' };

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

export interface Notification {
  subscriptionId: string;
  fromStatus: SubscriptionStatus;
  toStatus: SubscriptionStatus;
  reason: string;
}

export interface Notifier {
  notify(notification: Notification): void;
}

export interface SubscriptionResponse {
  id: string;
  customer_id: string;
  plan: string;
  payment_method_id: string;
  status: SubscriptionStatus;
  failure_count: number;
}

export interface WebhookResponse {
  outcome: WebhookOutcome | 'duplicate';
  status: SubscriptionStatus | null;
}

export function toSubscriptionResponse(subscription: Subscription): SubscriptionResponse {
  return {
    id: subscription.id,
    customer_id: subscription.customerId,
    plan: subscription.planId,
    payment_method_id: subscription.paymentMethodId,
    status: subscription.status,
    failure_count: subscription.failureCount,
  };
}
