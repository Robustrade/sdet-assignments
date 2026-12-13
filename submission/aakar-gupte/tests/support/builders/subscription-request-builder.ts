
export interface SubscriptionRequest {
  customer_id: string;
  plan: string;
  payment_method_id: string;
}

export class SubscriptionRequestBuilder {
  private customerId = "customer-123";
  private planId = "basic";
  private paymentMethodId = "payment-method-123";

  withCustomerId(customerId: string): this {
    this.customerId = customerId;
    return this;
  }

  withPlanId(planId: string): this {
    this.planId = planId;
    return this;
  }

  withPaymentMethodId(paymentMethodId: string): this {
    this.paymentMethodId = paymentMethodId;
    return this;
  }

  build(): SubscriptionRequest {
    return {
      customer_id: this.customerId,
      plan: this.planId,
      payment_method_id: this.paymentMethodId,
    };
  }
}
