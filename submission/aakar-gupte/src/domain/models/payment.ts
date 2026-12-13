export type PaymentAttemptOutcome = "succeeded" | "failed";

export class PaymentAttempt {
  readonly type = "payment_attempt" as const;

  constructor(
    public readonly id: string,
    public readonly invoiceId: string,
    public readonly amountMinorUnits: number,
    public readonly outcome: PaymentAttemptOutcome,
  ) {
    if (id.trim().length === 0) {
      throw new Error("Payment attempt id must not be empty");
    }

    if (invoiceId.trim().length === 0) {
      throw new Error("Invoice id must not be empty");
    }

    if (!Number.isSafeInteger(amountMinorUnits) || amountMinorUnits < 0) {
      throw new RangeError("Payment amount must be a non-negative safe integer");
    }
  }
}

export type RefundFinancialEvent = Readonly<{
  type: "refund_recorded";
  id: string;
  invoiceId: string;
  amountMinorUnits: number;
}>;

export type FinancialEvent = PaymentAttempt | RefundFinancialEvent;
