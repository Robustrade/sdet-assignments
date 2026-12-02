export interface CreateSubscriptionPayload {
  customer_id: string;
  plan: string;
  payment_method_id: string;
}

export class SubscriptionBuilder {
  private payload: CreateSubscriptionPayload = {
    customer_id: "cust_test_001",
    plan: "basic",
    payment_method_id: "pm_test_visa_4242",
  };

  withCustomerId(customerId: string): this {
    this.payload.customer_id = customerId;
    return this;
  }

  withPlan(plan: string): this {
    this.payload.plan = plan;
    return this;
  }

  withPaymentMethodId(paymentMethodId: string): this {
    this.payload.payment_method_id = paymentMethodId;
    return this;
  }

  build(): CreateSubscriptionPayload {
    return { ...this.payload };
  }
}
