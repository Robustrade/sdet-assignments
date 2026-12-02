export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled";

export type PlanName = "basic" | "pro";

export type PaymentOutcome = "success" | "decline" | "timeout";

export type WebhookEventType =
  | "payment.succeeded"
  | "payment.failed"
  | "payment.refunded";

export interface Customer {
  id: string;
  email: string;
}

export interface Plan {
  name: PlanName;
  amount: number;
  currency: string;
  trialDays: number;
}

export interface Subscription {
  id: string;
  customerId: string;
  plan: PlanName;
  status: SubscriptionStatus;
  paymentMethodId: string;
  createdAt: string;
  updatedAt: string;
  trialEndsAt: string | null;
  canceledAt: string | null;
}

export interface AuditEvent {
  previousStatus: SubscriptionStatus | null;
  newStatus: SubscriptionStatus;
  reason: string;
  createdAt: string;
}

export interface Invoice {
  id: string;
  subscriptionId: string;
  amount: number;
  currency: string;
  status: "pending" | "paid" | "failed" | "refunded";
  providerReference: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookPayload {
  event_id: string;
  type: WebhookEventType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

export interface PaymentRequest {
  customerId: string;
  paymentMethodId: string;
  amount: number;
  currency: string;
  idempotencyKey: string;
}

export interface PaymentResult {
  outcome: PaymentOutcome;
  reference: string;
}
