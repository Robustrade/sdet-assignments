import { BillingRepository } from '../persistence/BillingRepository';
import type { WebhookResult } from '../persistence/rows';
import type { Db } from '../persistence/schema';
import { SubscriptionRepository } from '../persistence/SubscriptionRepository';
import { IncomingEvent, WebhookEventRepository } from '../persistence/WebhookEventRepository';
import type { Clock } from '../shared/clock';
import type { BillingService } from './BillingService';

export const WEBHOOK_TYPES = ['payment.succeeded', 'payment.failed', 'payment.refunded'] as const;
export type WebhookType = (typeof WEBHOOK_TYPES)[number];

export type WebhookOutcome = Exclude<WebhookResult, 'processing'>;

/**
 * Processes one verified, well-formed provider event.
 *
 * The whole handling (claim the event_id, apply, record the result) is ONE transaction:
 * if anything throws, nothing is kept, so the provider's redelivery can be processed.
 */
export class WebhookService {
  private readonly events: WebhookEventRepository;
  private readonly billingRepo: BillingRepository;
  private readonly subscriptions: SubscriptionRepository;

  constructor(
    private readonly db: Db,
    private readonly billing: BillingService,
    private readonly clock: Clock,
  ) {
    this.events = new WebhookEventRepository(db);
    this.billingRepo = new BillingRepository(db);
    this.subscriptions = new SubscriptionRepository(db);
  }

  handle(event: IncomingEvent & { type: WebhookType }): { result: WebhookOutcome; detail: string | null } {
    return this.db.transaction(() => {
      const rowId = this.events.claim(event, this.clock.now());
      if (rowId === null) return { result: 'duplicate' as const, detail: null };

      const outcome = this.apply(event);
      this.events.finish(rowId, outcome.result, outcome.detail);
      return outcome;
    })();
  }

  private apply(event: IncomingEvent & { type: WebhookType }): {
    result: Exclude<WebhookOutcome, 'duplicate'>;
    detail: string | null;
  } {
    const invoice = this.billingRepo.findInvoice(event.invoice_id);
    if (!invoice || invoice.subscription_id !== event.subscription_id) {
      return { result: 'rejected', detail: 'invoice does not exist for this subscription' };
    }
    if (invoice.amount !== event.amount || invoice.currency !== event.currency) {
      return {
        result: 'rejected',
        detail: `amount mismatch: invoice ${invoice.amount} ${invoice.currency}, event ${event.amount} ${event.currency}`,
      };
    }

    const sub = this.subscriptions.get(invoice.subscription_id);
    if (sub.status === 'canceled' && event.type !== 'payment.refunded') {
      return { result: 'ignored', detail: 'subscription is canceled (terminal)' };
    }

    if (event.type === 'payment.refunded') {
      const paid = this.billingRepo.succeededPayment(invoice.id);
      if (!paid) return { result: 'ignored', detail: 'nothing was paid on this invoice' };
      if (!this.billingRepo.markRefunded(paid.id, this.clock.now())) {
        return { result: 'stale', detail: 'payment already refunded' };
      }
      this.billingRepo.notify(sub.id, 'refund_issued', paid.id, this.clock.now());
      return { result: 'applied', detail: null };
    }

    // succeeded / failed settle the attempt that is still pending. If none is pending,
    // the outcome is already known (e.g. failed after succeeded) -> stale, nothing changes.
    const pending = this.billingRepo.findPendingPayment(invoice.id);
    if (!pending) return { result: 'stale', detail: `invoice ${invoice.status}, no pending payment` };

    const result =
      event.type === 'payment.succeeded'
        ? this.billing.settleSuccess(pending.id, null, 'webhook', event.event_id)
        : this.billing.settleFailure(pending.id, 'declined (webhook)', 'webhook', event.event_id);
    return { result, detail: null };
  }
}
