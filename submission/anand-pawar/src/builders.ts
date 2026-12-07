import { createHmac } from "node:crypto";
import { PlanName } from "./domain.js";

export class SubscriptionRequestBuilder {
  private customerId = "cust_001";
  private plan: PlanName = "basic";
  private paymentMethodId = "pm_test_visa_4242";

  forCustomer(customerId: string): this {
    this.customerId = customerId;
    return this;
  }

  withPlan(plan: PlanName): this {
    this.plan = plan;
    return this;
  }

  withPaymentMethod(paymentMethodId: string): this {
    this.paymentMethodId = paymentMethodId;
    return this;
  }

  build() {
    return {
      customer_id: this.customerId,
      plan: this.plan,
      payment_method_id: this.paymentMethodId
    };
  }
}

export interface WebhookInput {
  eventId: string;
  type: "payment.succeeded" | "payment.failed" | "payment.refunded";
  subscriptionId: string;
  invoiceId: string;
  amount?: number;
  currency?: "USD";
  sequence?: number;
}

export class WebhookPayloadBuilder {
  private input: WebhookInput;

  constructor(input: WebhookInput) {
    this.input = input;
  }

  sign(secret: string): { rawBody: Buffer; signature: string; payload: object } {
    const payload = {
      event_id: this.input.eventId,
      type: this.input.type,
      subscription_id: this.input.subscriptionId,
      invoice_id: this.input.invoiceId,
      amount: this.input.amount ?? 4900,
      currency: this.input.currency ?? "USD",
      sequence: this.input.sequence ?? 1
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
    return { rawBody, signature, payload };
  }
}
