import type { SubscriptionStatus } from '../domain/state-machine';

export interface CustomerRow {
  id: string;
  name: string;
  created_at: string;
}

export interface PaymentMethodRow {
  id: string;
  customer_id: string;
  status: 'valid' | 'expired';
}

export interface SubscriptionRow {
  id: string;
  customer_id: string;
  payment_method_id: string;
  plan: string;
  status: SubscriptionStatus;
  trial_end: string;
  current_period_start: string;
  current_period_end: string;
  retry_count: number;
  next_retry_at: string | null;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
}

export type InvoiceStatus = 'pending' | 'failed' | 'paid' | 'void' | 'refunded';

export interface InvoiceRow {
  id: string;
  subscription_id: string;
  kind: 'initial' | 'renewal';
  amount: number;
  currency: string;
  status: InvoiceStatus;
  period_start: string;
  period_end: string;
  created_at: string;
  updated_at: string;
}

export type AttemptOutcome = 'pending' | 'succeeded' | 'declined' | 'timeout';

export interface PaymentAttemptRow {
  id: string;
  invoice_id: string;
  subscription_id: string;
  attempt_no: number;
  idempotency_key: string;
  amount: number;
  currency: string;
  outcome: AttemptOutcome;
  provider_calls: number;
  provider_charge_id: string | null;
  failure_reason: string | null;
  settled_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookEventRow {
  event_id: string;
  type: string;
  subscription_id: string | null;
  invoice_id: string | null;
  result: 'processed' | 'ignored';
  reason: string | null;
  received_count: number;
  first_received_at: string;
  last_received_at: string;
}

export type CauseType = 'api' | 'scheduler' | 'webhook' | 'billing';

export interface AuditEventRow {
  seq: number;
  subscription_id: string;
  event: string;
  from_status: SubscriptionStatus | null;
  to_status: SubscriptionStatus;
  cause_type: CauseType;
  cause_ref: string | null;
  at: string;
}

export interface NotificationRow {
  id: number;
  subscription_id: string;
  kind: string;
  dedupe_key: string;
  created_at: string;
}

export interface Cause {
  type: CauseType;
  ref?: string;
}
