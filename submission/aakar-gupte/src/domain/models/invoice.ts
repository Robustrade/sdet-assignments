import type { PaymentAttemptOutcome } from "./payment.js";

export type InvoiceStatus = "pending" | "failed" | "paid";

export type InvoicePaymentResult =
  | { kind: "recorded"; status: InvoiceStatus }
  | { kind: "ignored"; status: "paid"; reason: "already_paid" };

export class Invoice {
  private currentStatus: InvoiceStatus;

  constructor(
    public readonly id: string,
    public readonly subscriptionId: string,
    public readonly amountMinorUnits: number,
    initialStatus: InvoiceStatus = "pending",
  ) {
    if (id.trim().length === 0) {
      throw new Error("Invoice id must not be empty");
    }

    if (subscriptionId.trim().length === 0) {
      throw new Error("Subscription id must not be empty");
    }

    if (!Number.isSafeInteger(amountMinorUnits) || amountMinorUnits < 0) {
      throw new RangeError("Invoice amount must be a non-negative safe integer");
    }

    this.currentStatus = initialStatus;
  }

  get status(): InvoiceStatus {
    return this.currentStatus;
  }

  recordPaymentOutcome(outcome: PaymentAttemptOutcome): InvoicePaymentResult {
    if (this.currentStatus === "paid") {
      return {
        kind: "ignored",
        status: "paid",
        reason: "already_paid",
      };
    }

    this.currentStatus = outcome === "succeeded" ? "paid" : "failed";
    return { kind: "recorded", status: this.currentStatus };
  }
}
