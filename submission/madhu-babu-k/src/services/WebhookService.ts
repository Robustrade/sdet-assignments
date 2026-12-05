import type { Database } from 'better-sqlite3';
import type { Clock } from '../clock';
import { newId } from '../ids';
import { InvoiceRepository, type Invoice } from '../repositories/InvoiceRepository';
import { PaymentRepository } from '../repositories/PaymentRepository';
import { SubscriptionRepository } from '../repositories/SubscriptionRepository';
import { WebhookEventRepository, type WebhookOutcome } from '../repositories/WebhookEventRepository';
import type { WebhookEvent } from '../webhooks/parseWebhookEvent';

/**
 * Applies provider webhooks. Each event runs in one SQLite transaction: the event_id row is
 * inserted first (duplicate -> stop), then the side effects. Any error rolls back everything,
 * including the event row, so a redelivery can still be processed (STRATEGY.md 6).
 */
export class WebhookService {
  private readonly events: WebhookEventRepository;
  private readonly invoices: InvoiceRepository;
  private readonly payments: PaymentRepository;
  private readonly subscriptions: SubscriptionRepository;

  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {
    this.events = new WebhookEventRepository(db);
    this.invoices = new InvoiceRepository(db);
    this.payments = new PaymentRepository(db);
    this.subscriptions = new SubscriptionRepository(db);
  }

  handle(event: WebhookEvent, rawPayload: string): WebhookOutcome | 'duplicate' {
    return this.db.transaction(() => {
      const now = this.clock.now().toISOString();
      if (!this.events.insertIfNew(event.id, event.type, rawPayload, now)) return 'duplicate';

      const outcome = this.apply(event, now);
      this.events.setOutcome(event.id, outcome);
      return outcome;
    })();
  }

  private apply(event: WebhookEvent, now: string): WebhookOutcome {
    const invoice = this.invoices.findById(event.data.invoice_id);
    if (!invoice) return 'ignored';

    // A9: an event older than the last one applied to this subscription changes nothing.
    const sub = this.subscriptions.findById(invoice.subscriptionId)!;
    const eventAt = new Date(event.created_at).toISOString();
    if (sub.lastEventAt && eventAt < sub.lastEventAt) return 'stale';

    const outcome = this.applyByType(event, invoice, now);
    if (outcome === 'applied') this.subscriptions.setLastEventAt(sub.id, eventAt);
    return outcome;
  }

  private applyByType(event: WebhookEvent, invoice: Invoice, now: string): WebhookOutcome {
    switch (event.type) {
      case 'payment.succeeded':
        return this.applySucceeded(event, invoice, now);
      case 'payment.failed':
        return this.applyFailed(event, invoice, now);
      case 'payment.refunded':
        return this.applyRefunded(event, invoice);
    }
  }

  /** A newer success can settle a pending or a failed invoice. */
  private applySucceeded(event: WebhookEvent, invoice: Invoice, now: string): WebhookOutcome {
    if (invoice.status !== 'pending' && invoice.status !== 'failed') return 'ignored';
    this.invoices.setStatus(invoice.id, 'paid');
    this.recordPayment(event, 'succeeded', now);
    this.moveSubscriptionTo(invoice.subscriptionId, 'active', event, now);
    return 'applied';
  }

  private applyFailed(event: WebhookEvent, invoice: Invoice, now: string): WebhookOutcome {
    // A failure for an invoice that is already settled must not regress the subscription.
    if (invoice.status !== 'pending') return 'ignored';
    this.invoices.setStatus(invoice.id, 'failed');
    this.recordPayment(event, 'failed', now);
    this.moveSubscriptionTo(invoice.subscriptionId, 'past_due', event, now);
    return 'applied';
  }

  /** A7: the payment and invoice become refunded; the lifecycle does not change. */
  private applyRefunded(event: WebhookEvent, invoice: Invoice): WebhookOutcome {
    if (invoice.status !== 'paid') return 'ignored';
    const payment = this.payments.findSucceeded(invoice.id, event.data.charge_id);
    if (!payment) return 'ignored';
    this.payments.markRefunded(payment.id);
    this.invoices.setStatus(invoice.id, 'refunded');
    return 'applied';
  }

  private recordPayment(event: WebhookEvent, status: 'succeeded' | 'failed', now: string): void {
    this.payments.insert({
      id: newId('pay'),
      invoiceId: event.data.invoice_id,
      providerChargeId: event.data.charge_id,
      amount: event.data.amount,
      status,
      failureReason: status === 'failed' ? (event.data.failure_reason ?? null) : null,
      createdAt: now,
    });
  }

  /**
   * No-op when already there, or when canceled: canceled is terminal, so a late event only
   * records the money facts. Otherwise goes through the state machine and the audit log.
   */
  private moveSubscriptionTo(subscriptionId: string, to: 'active' | 'past_due', event: WebhookEvent, now: string): void {
    const sub = this.subscriptions.findById(subscriptionId)!;
    if (sub.status === to || sub.status === 'canceled') return;
    this.subscriptions.applyTransition(subscriptionId, to, { trigger: event.type, at: now, eventId: event.id });
  }
}
