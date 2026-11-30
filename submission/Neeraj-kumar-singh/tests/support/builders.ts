export class SubscriptionRequestBuilder {
  private customerId: string | undefined = 'cust_001';
  private plan: string | undefined = 'basic';
  private paymentMethodId: string | undefined = 'pm_test_visa_4242';
  private readonly omitted = new Set<string>();

  withCustomer(customerId: string): this {
    this.customerId = customerId;
    return this;
  }

  withPlan(plan: string): this {
    this.plan = plan;
    return this;
  }

  withPaymentMethod(paymentMethodId: string): this {
    this.paymentMethodId = paymentMethodId;
    return this;
  }

  omit(field: 'customer_id' | 'plan' | 'payment_method_id'): this {
    this.omitted.add(field);
    return this;
  }

  build(): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (!this.omitted.has('customer_id')) {
      body.customer_id = this.customerId;
    }
    if (!this.omitted.has('plan')) {
      body.plan = this.plan;
    }
    if (!this.omitted.has('payment_method_id')) {
      body.payment_method_id = this.paymentMethodId;
    }
    return body;
  }
}

export class WebhookPayloadBuilder {
  private eventId = 'evt_0001';
  private type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded' = 'payment.succeeded';
  private subscriptionId = 'sub_0001';
  private invoiceId = 'inv_0001';
  private amount = 1900;
  private currency = 'USD';

  withEventId(eventId: string): this {
    this.eventId = eventId;
    return this;
  }

  withType(type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded'): this {
    this.type = type;
    return this;
  }

  forSubscription(subscriptionId: string, amount: number): this {
    this.subscriptionId = subscriptionId;
    this.amount = amount;
    return this;
  }

  withInvoiceId(invoiceId: string): this {
    this.invoiceId = invoiceId;
    return this;
  }

  withAmount(amount: number): this {
    this.amount = amount;
    return this;
  }

  withCurrency(currency: 'USD'): this {
    this.currency = currency;
    return this;
  }

  toRaw(): string {
    return JSON.stringify({
      event_id: this.eventId,
      type: this.type,
      subscription_id: this.subscriptionId,
      invoice_id: this.invoiceId,
      amount: this.amount,
      currency: this.currency,
    });
  }
}
