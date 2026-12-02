import { randomUUID } from "node:crypto";
import type {
  WebhookEventType,
  WebhookPayload,
} from "../src/types/billing.types.js";

export class WebhookBuilder {
  private payload: WebhookPayload = {
    event_id: `evt_${randomUUID()}`,
    type: "payment.succeeded",
    subscription_id: "sub_test_001",
    invoice_id: "inv_test_001",
    amount: 4900,
    currency: "USD",
  };

  withEventId(eventId: string): this {
    this.payload.event_id = eventId;
    return this;
  }

  withType(type: WebhookEventType): this {
    this.payload.type = type;
    return this;
  }

  withSubscriptionId(subscriptionId: string): this {
    this.payload.subscription_id = subscriptionId;
    return this;
  }

  withInvoiceId(invoiceId: string): this {
    this.payload.invoice_id = invoiceId;
    return this;
  }

  withAmount(amount: number): this {
    this.payload.amount = amount;
    return this;
  }

  withCurrency(currency: string): this {
    this.payload.currency = currency;
    return this;
  }

  build(): WebhookPayload {
    return { ...this.payload };
  }
}
