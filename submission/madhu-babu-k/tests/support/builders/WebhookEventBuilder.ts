export type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

/** Webhook payload as sent by the provider (STRATEGY.md 5). */
export interface WebhookPayload {
  id: string;
  type: WebhookType;
  created_at: string;
  data: {
    invoice_id: string;
    charge_id: string;
    amount: number;
    failure_reason?: string;
  };
}

const DEFAULT_GAP_MS = 60_000;
const iso = (t: string | Date) => new Date(t).toISOString();
const shift = (t: string | Date, ms: number) => new Date(new Date(t).getTime() + ms).toISOString();

let counter = 0;

/** e.g. aWebhook().failed().forInvoice(id).olderThan(t).build() */
export class WebhookEventBuilder {
  private readonly n = ++counter;
  private payload: WebhookPayload = {
    id: `evt_test_${this.n}`,
    type: 'payment.succeeded',
    created_at: '2026-01-01T00:00:00.000Z',
    data: { invoice_id: 'inv_unset', charge_id: `ch_wh_${this.n}`, amount: 999 },
  };

  succeeded(): this {
    return this.ofType('payment.succeeded');
  }

  failed(reason = 'card_declined'): this {
    this.ofType('payment.failed');
    this.payload.data.failure_reason = reason;
    return this;
  }

  refunded(): this {
    return this.ofType('payment.refunded');
  }

  forInvoice(invoiceId: string): this {
    this.payload.data.invoice_id = invoiceId;
    return this;
  }

  withId(eventId: string): this {
    this.payload.id = eventId;
    return this;
  }

  withChargeId(chargeId: string): this {
    this.payload.data.charge_id = chargeId;
    return this;
  }

  withAmount(amount: number): this {
    this.payload.data.amount = amount;
    return this;
  }

  at(instant: string | Date): this {
    this.payload.created_at = iso(instant);
    return this;
  }

  olderThan(instant: string | Date, byMs = DEFAULT_GAP_MS): this {
    this.payload.created_at = shift(instant, -byMs);
    return this;
  }

  newerThan(instant: string | Date, byMs = DEFAULT_GAP_MS): this {
    this.payload.created_at = shift(instant, byMs);
    return this;
  }

  build(): WebhookPayload {
    return { ...this.payload, data: { ...this.payload.data } };
  }

  private ofType(type: WebhookType): this {
    this.payload.type = type;
    if (type !== 'payment.failed') delete this.payload.data.failure_reason;
    return this;
  }
}

export const aWebhook = () => new WebhookEventBuilder();
