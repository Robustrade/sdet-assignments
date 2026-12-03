import { inTransaction, type Database } from '../persistence/database';
import type { Repositories } from '../persistence/repositories';
import type { BillingRules } from './BillingRules';

export const WEBHOOK_TYPES = ['payment.succeeded', 'payment.failed', 'payment.refunded'] as const;
export type WebhookType = (typeof WEBHOOK_TYPES)[number];

export interface PaymentWebhookEvent {
  event_id: string;
  type: WebhookType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
  provider_charge_id?: string;
}

export type WebhookResult =
  | { result: 'duplicate' }
  | { result: 'applied' }
  | { result: 'ignored'; reason: string };

type Decision = { outcome: 'applied' } | { outcome: 'ignored'; reason: string };

export class WebhookProcessor {
  constructor(
    private readonly db: Database,
    private readonly repos: Repositories,
    private readonly rules: BillingRules,
  ) {}

  /** Signature and payload shape are already checked by the HTTP layer. */
  process(event: PaymentWebhookEvent): WebhookResult {
    return inTransaction(this.db, () => {
      if (this.repos.webhookEvents.find(event.event_id)) {
        this.repos.webhookEvents.registerRedelivery(event.event_id);
        return { result: 'duplicate' as const };
      }

      const decision = this.apply(event);
      this.repos.webhookEvents.record({
        eventId: event.event_id,
        type: event.type,
        subscriptionId: event.subscription_id,
        invoiceId: event.invoice_id,
        outcome: decision.outcome,
        reason: decision.outcome === 'ignored' ? decision.reason : undefined,
      });
      return decision.outcome === 'applied'
        ? { result: 'applied' as const }
        : { result: 'ignored' as const, reason: decision.reason };
    });
  }

  private apply(event: PaymentWebhookEvent): Decision {
    const sub = this.repos.subscriptions.findById(event.subscription_id);
    if (!sub) return ignore('unknown_subscription');

    const invoice = this.repos.invoices.findById(event.invoice_id);
    if (!invoice || invoice.subscriptionId !== sub.id) return ignore('unknown_invoice');
    if (invoice.amount !== event.amount || invoice.currency !== event.currency) return ignore('amount_mismatch');

    const ctx = { source: 'webhook' as const, reference: event.event_id };

    switch (event.type) {
      case 'payment.succeeded':
        if (sub.status === 'canceled') return ignore('subscription_canceled');
        if (invoice.status !== 'pending') return ignore('invoice_already_settled');
        this.repos.invoices.markPaid(invoice.id, event.provider_charge_id ?? `ch_${event.event_id}`);
        this.rules.paymentSucceeded(sub, { ...ctx, cause: 'charge_succeeded' });
        return { outcome: 'applied' };

      case 'payment.failed':
        if (sub.status === 'canceled') return ignore('subscription_canceled');
        // a failure for an invoice that is already settled is stale / out of order
        if (invoice.status !== 'pending') return ignore('invoice_already_settled');
        this.repos.invoices.markFailed(invoice.id);
        this.rules.paymentFailed(sub, { ...ctx, cause: 'charge_failed' });
        return { outcome: 'applied' };

      case 'payment.refunded':
        if (invoice.status !== 'paid') return ignore('invoice_not_paid');
        this.repos.invoices.markRefunded(invoice.id);
        return { outcome: 'applied' };
    }
  }
}

const ignore = (reason: string): Decision => ({ outcome: 'ignored', reason });
