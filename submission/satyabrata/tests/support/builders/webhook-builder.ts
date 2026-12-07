/**
 * Builder for provider webhook payloads.
 *   aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_1').build()
 */
export type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

export interface WebhookEvent {
  event_id: string;
  type: WebhookType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
  charge_id?: string;
  failure_reason?: string;
  [extra: string]: unknown;
}

let eventSeq = 0;

export class WebhookEventBuilder {
  private event: Partial<WebhookEvent> = { type: 'payment.succeeded', currency: 'USD' };
  private readonly removed = new Set<string>();

  paymentSucceeded(chargeId?: string): this {
    this.event.type = 'payment.succeeded';
    if (chargeId) this.event.charge_id = chargeId;
    return this;
  }

  paymentFailed(reason = 'card_declined'): this {
    this.event.type = 'payment.failed';
    this.event.failure_reason = reason;
    return this;
  }

  refunded(): this {
    this.event.type = 'payment.refunded';
    return this;
  }

  forInvoice(invoice: { id: string; amount: number; currency: string }, subscriptionId: string): this {
    this.event.invoice_id = invoice.id;
    this.event.amount = invoice.amount;
    this.event.currency = invoice.currency;
    this.event.subscription_id = subscriptionId;
    return this;
  }

  withEventId(id: string): this {
    this.event.event_id = id;
    return this;
  }

  withSubscriptionId(id: string): this {
    this.event.subscription_id = id;
    return this;
  }

  withAmount(amount: number): this {
    this.event.amount = amount;
    return this;
  }

  /** Drops a field to build malformed payloads. */
  without(field: keyof WebhookEvent): this {
    this.removed.add(field as string);
    return this;
  }

  build(): WebhookEvent {
    const event = {
      event_id: this.event.event_id ?? `evt_${String(++eventSeq).padStart(4, '0')}`,
      subscription_id: 'sub_missing',
      invoice_id: 'inv_missing',
      amount: 1,
      ...this.event,
    } as WebhookEvent;
    for (const field of this.removed) delete event[field];
    return event;
  }
}

export const aWebhook = () => new WebhookEventBuilder();
