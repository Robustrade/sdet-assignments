
import type { Invoice } from "../domain/models/invoice.js";
import type { PaymentAttempt } from "../domain/models/payment.js";
import type { Subscription } from "../domain/models/subscription.js";

export interface CreateSubscriptionRecords {
  customerId: string;
  paymentMethodId: string;
  subscription: Subscription;
  invoice?: Invoice;
  paymentAttempt?: PaymentAttempt;
}

export interface ProcessWebhookRecords {
  event: {
    eventId: string;
    type: "payment.succeeded" | "payment.failed" | "payment.refunded";
    subscriptionId: string;
    invoiceId: string;
    amountMinorUnits: number;
    currency: string;
    processingStatus: "processed" | "ignored";
  };
  subscription: Subscription;
  invoice: Invoice;
  paymentAttempt?: PaymentAttempt;
}

export interface SubscriptionRepository {
  create(records: CreateSubscriptionRecords): void;
  findById(id: string): Subscription | null;
  update(subscription: Subscription): void;
  findInvoiceWithSubscription(
    invoiceId: string,
  ): { invoice: Invoice; subscription: Subscription } | null;
  processWebhook(records: ProcessWebhookRecords): "inserted" | "duplicate";
}
