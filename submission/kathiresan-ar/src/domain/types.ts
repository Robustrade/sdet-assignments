import type { PlanName } from './plans';

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type InvoiceStatus = 'pending' | 'paid' | 'failed' | 'refunded';

export interface Subscription {
  id: string;
  customerId: string;
  plan: PlanName;
  paymentMethodId: string;
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  nextBillingAt: string | null;
  failedAttempts: number;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Invoice {
  id: string;
  subscriptionId: string;
  amount: number;
  currency: string;
  status: InvoiceStatus;
  attempt: number;
  providerChargeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type WebhookOutcome = 'applied' | 'ignored';

export interface WebhookEventRecord {
  eventId: string;
  type: string;
  subscriptionId: string | null;
  invoiceId: string | null;
  outcome: WebhookOutcome;
  reason: string | null;
  deliveryCount: number;
  firstReceivedAt: string;
  lastReceivedAt: string;
}

export interface AuditEntry {
  seq: number;
  subscriptionId: string;
  fromStatus: SubscriptionStatus | null;
  toStatus: SubscriptionStatus;
  cause: string;
  source: 'api' | 'billing' | 'webhook';
  reference: string | null;
  createdAt: string;
}
