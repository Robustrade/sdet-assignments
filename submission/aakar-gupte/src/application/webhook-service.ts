import { randomUUID } from "node:crypto";
import { PaymentAttempt } from "../domain/models/payment.js";
import type { ProcessWebhookRecords } from "../ports/subscription-repository.js";
import type { SubscriptionRepository } from "../ports/subscription-repository.js";

export type WebhookEventInput = Omit<
  ProcessWebhookRecords["event"],
  "processingStatus"
>;

export type WebhookServiceResult =
  | {
      kind: "rejected";
      reason:
        | "invoice_not_found"
        | "subscription_mismatch"
        | "amount_mismatch"
        | "unsupported_currency";
    }
  | {
      kind: "recorded" | "duplicate";
      processingStatus: "processed" | "ignored";
    };

const SUPPORTED_CURRENCY = "USD";

export class WebhookService {
  constructor(private readonly subscriptions: SubscriptionRepository) {}

  process(event: WebhookEventInput): WebhookServiceResult {
    const invoiceContext = this.subscriptions.findInvoiceWithSubscription(
      event.invoiceId,
    );

    if (invoiceContext === null) {
      return { kind: "rejected", reason: "invoice_not_found" };
    }

    const { invoice, subscription } = invoiceContext;

    if (
      subscription.id !== event.subscriptionId ||
      invoice.subscriptionId !== subscription.id
    ) {
      return { kind: "rejected", reason: "subscription_mismatch" };
    }

    if (event.amountMinorUnits !== invoice.amountMinorUnits) {
      return { kind: "rejected", reason: "amount_mismatch" };
    }

    if (event.currency !== SUPPORTED_CURRENCY) {
      return { kind: "rejected", reason: "unsupported_currency" };
    }

    let processingStatus: "processed" | "ignored" = "processed";
    let paymentAttempt: PaymentAttempt | undefined;

    if (event.type === "payment.refunded") {
      if (invoice.status !== "paid") {
        processingStatus = "ignored";
      }
    } else if (
      subscription.status === "canceled" ||
      invoice.status === "paid"
    ) {
      processingStatus = "ignored";
    } else {
      const lifecycleEvent =
        event.type === "payment.succeeded"
          ? subscription.status === "trialing"
            ? { type: "first_charge_succeeded" as const }
            : subscription.status === "past_due"
              ? { type: "retry_succeeded" as const }
              : undefined
          : subscription.status === "trialing"
            ? { type: "first_charge_failed" as const }
            : subscription.status === "active"
              ? { type: "recurring_charge_failed" as const }
              : undefined;

      if (lifecycleEvent !== undefined) {
        const transition = subscription.apply(lifecycleEvent);
        if (transition.kind === "rejected") {
          processingStatus = "ignored";
        }
      }

      if (processingStatus === "processed") {
        const outcome =
          event.type === "payment.succeeded" ? "succeeded" : "failed";
        const invoiceResult = invoice.recordPaymentOutcome(outcome);

        if (invoiceResult.kind === "ignored") {
          processingStatus = "ignored";
        } else {
          paymentAttempt = new PaymentAttempt(
            randomUUID(),
            invoice.id,
            event.amountMinorUnits,
            outcome,
          );
        }
      }
    }

    const persistenceResult = this.subscriptions.processWebhook({
      event: { ...event, processingStatus },
      subscription,
      invoice,
      ...(paymentAttempt === undefined ? {} : { paymentAttempt }),
    });

    return {
      kind: persistenceResult === "duplicate" ? "duplicate" : "recorded",
      processingStatus,
    };
  }
}
