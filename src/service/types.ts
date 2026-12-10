export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type PlanType = 'basic' | 'pro';
export type WebhookEventType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

export interface SubscriptionRecord {
  id: string;
  customer_id: string;
  plan: PlanType;
  payment_method_id: string;
  status: SubscriptionStatus;
  retry_count: number;
  created_at: string;
  updated_at: string;
}

export interface InvoiceRecord {
  id: string;
  subscription_id: string;
  amount: number;
  currency: string;
  status: 'paid' | 'failed' | 'refunded';
  provider_ref: string | null;
  created_at: string;
}

export interface WebhookEventRecord {
  event_id: string;
  event_type: string;
  subscription_id: string;
  outcome: 'processed' | 'duplicate_ignored' | 'transition_rejected';
  processed_at: string;
}

export interface AuditEventRecord {
  id: number;
  subscription_id: string;
  from_status: string | null;
  to_status: string;
  reason: string;
  created_at: string;
}