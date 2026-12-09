import { randomUUID } from 'node:crypto';
import type { InvoiceRow } from '../../../src/persistence/rows';

export type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

export interface WebhookPayload {
  event_id: string;
  type: WebhookType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
  [extra: string]: unknown;
}

/**
 * Builder for provider webhook payloads. `forInvoice` copies the ids, amount and
 * currency from the stored invoice, so a test only states the event type.
 * Every build gets a fresh event_id unless one is set: re-delivery is always explicit.
 */
export class WebhookEventBuilder {
  private payload: WebhookPayload = {
    event_id: '',
    type: 'payment.succeeded',
    subscription_id: 'sub_unknown',
    invoice_id: 'inv_unknown',
    amount: 999,
    currency: 'USD',
  };

  succeeded(): this {
    return this.ofType('payment.succeeded');
  }

  failed(): this {
    return this.ofType('payment.failed');
  }

  refunded(): this {
    return this.ofType('payment.refunded');
  }

  ofType(type: WebhookType): this {
    this.payload = { ...this.payload, type };
    return this;
  }

  forInvoice(invoice: Pick<InvoiceRow, 'id' | 'subscription_id' | 'amount' | 'currency'>): this {
    this.payload = {
      ...this.payload,
      subscription_id: invoice.subscription_id,
      invoice_id: invoice.id,
      amount: invoice.amount,
      currency: invoice.currency,
    };
    return this;
  }

  withEventId(eventId: string): this {
    this.payload = { ...this.payload, event_id: eventId };
    return this;
  }

  withAmount(amount: number): this {
    this.payload = { ...this.payload, amount };
    return this;
  }

  build(): WebhookPayload {
    const event_id = this.payload.event_id || `evt_${randomUUID().slice(0, 8)}`;
    return { ...this.payload, event_id };
  }
}

export const aWebhookEvent = () => new WebhookEventBuilder();
