export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled";
export type PlanName = "basic" | "pro";
export type PaymentStatus = "pending" | "succeeded" | "failed" | "refunded";

export interface Plan {
  name: PlanName;
  amount: number;
  trialDays: number;
}

export const plans: Record<PlanName, Plan> = {
  basic: { name: "basic", amount: 1000, trialDays: 7 },
  pro: { name: "pro", amount: 4900, trialDays: 14 }
};

export interface Subscription {
  id: string;
  customerId: string;
  paymentMethodId: string;
  plan: PlanName;
  status: SubscriptionStatus;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Invoice {
  id: string;
  subscriptionId: string;
  eventId?: string;
  amount: number;
  currency: "USD";
  status: PaymentStatus;
  providerReference?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEvent {
  eventId: string;
  type: "payment.succeeded" | "payment.failed" | "payment.refunded";
  subscriptionId: string;
  invoiceId: string;
  sequence: number;
  receivedAt: string;
}

export interface AuditEntry {
  id: string;
  subscriptionId: string;
  fromStatus: SubscriptionStatus;
  toStatus: SubscriptionStatus;
  source: "api" | "webhook";
  eventId?: string;
  createdAt: string;
}
