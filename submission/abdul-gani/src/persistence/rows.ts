import type { SubscriptionStatus } from '../domain/subscriptionStateMachine';

/** Row shapes exactly as stored (snake_case, ISO-8601 strings for timestamps). */

export interface SubscriptionRow {
  id: string;
  customer_id: string;
  payment_method_id: string;
  plan: string;
  status: SubscriptionStatus;
  price_amount: number;
  currency: string;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  next_charge_at: string | null;
  failed_attempts: number;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvoiceRow {
  id: string;
  subscription_id: string;
  kind: 'first' | 'renewal';
  amount: number;
  currency: string;
  status: 'open' | 'paid' | 'void';
  period_start: string;
  period_end: string;
  created_at: string;
  paid_at: string | null;
}

export interface PaymentRow {
  id: string;
  invoice_id: string;
  subscription_id: string;
  attempt_no: number;
  amount: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed';
  failure_reason: string | null;
  provider_payment_id: string | null;
  refunded_at: string | null;
  created_at: string;
  updated_at: string;
}

export type WebhookResult = 'processing' | 'applied' | 'duplicate' | 'stale' | 'ignored' | 'rejected';

export interface WebhookEventRow {
  id: number;
  event_id: string;
  type: string;
  subscription_id: string | null;
  invoice_id: string | null;
  amount: number | null;
  currency: string | null;
  result: WebhookResult;
  detail: string | null;
  received_at: string;
}

export type AuditSource = 'api' | 'billing' | 'webhook';

export interface AuditRow {
  id: number;
  subscription_id: string;
  from_status: SubscriptionStatus | null;
  to_status: SubscriptionStatus;
  event: string;
  source: AuditSource;
  reference: string | null;
  created_at: string;
}

export type NotificationKind = 'payment_receipt' | 'payment_failed' | 'refund_issued' | 'subscription_canceled';

export interface NotificationRow {
  id: number;
  subscription_id: string;
  kind: NotificationKind;
  reference: string;
  created_at: string;
}
