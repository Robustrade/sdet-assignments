import type { Invoice } from '../../../src/domain/types';

let seq = 0;

type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

export class WebhookEventBuilder {
  private event: Record<string, unknown>;

  constructor(type: WebhookType) {
    seq += 1;
    this.event = {
      event_id: `evt_${String(seq).padStart(6, '0')}`,
      type,
      subscription_id: 'sub_unknown',
      invoice_id: 'inv_unknown',
      amount: 4900,
      currency: 'USD',
    };
  }

  /** Points the event at a real invoice and copies its amount/currency. */
  forInvoice(invoice: Invoice): this {
    this.event.subscription_id = invoice.subscriptionId;
    this.event.invoice_id = invoice.id;
    this.event.amount = invoice.amount;
    this.event.currency = invoice.currency;
    return this;
  }

  withEventId(id: string): this {
    this.event.event_id = id;
    return this;
  }

  withAmount(amount: unknown): this {
    this.event.amount = amount;
    return this;
  }

  forSubscription(id: string): this {
    this.event.subscription_id = id;
    return this;
  }

  without(field: string): this {
    delete this.event[field];
    return this;
  }

  build(): Record<string, unknown> {
    return { ...this.event };
  }
}

export const aPaymentSucceededEvent = () => new WebhookEventBuilder('payment.succeeded');
export const aPaymentFailedEvent = () => new WebhookEventBuilder('payment.failed');
export const aPaymentRefundedEvent = () => new WebhookEventBuilder('payment.refunded');
