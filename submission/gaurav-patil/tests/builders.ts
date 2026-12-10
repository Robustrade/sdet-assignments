import { signWebhookBody } from '../src/app.js';

export class SubscriptionBuilder {
  private customerId = 'cust_default';
  private plan = 'pro';
  private paymentMethodId = 'pm_visa_4242';

  forCustomer(id: string): this {
    this.customerId = id;
    return this;
  }

  withPlan(plan: string): this {
    this.plan = plan;
    return this;
  }

  withPaymentMethod(id: string): this {
    this.paymentMethodId = id;
    return this;
  }

  build() {
    return {
      customer_id: this.customerId,
      plan: this.plan,
      payment_method_id: this.paymentMethodId,
    };
  }
}

export class WebhookBuilder {
  private eventId = 'evt_1';
  private type = 'payment.succeeded';
  private subscriptionId = 'sub_001';
  private invoiceId = 'inv_100';
  private amount = 4900;
  private currency = 'USD';
  private retriesExhausted = false;

  withEventId(id: string): this {
    this.eventId = id;
    return this;
  }

  withType(type: string): this {
    this.type = type;
    return this;
  }

  forSubscription(id: string): this {
    this.subscriptionId = id;
    return this;
  }

  forInvoice(id: string): this {
    this.invoiceId = id;
    return this;
  }

  withAmount(amount: number): this {
    this.amount = amount;
    return this;
  }

  exhausted(): this {
    this.retriesExhausted = true;
    return this;
  }

  buildSigned(secret?: string): { rawBody: string; signature: string } {
    const body: Record<string, unknown> = {
      event_id: this.eventId,
      type: this.type,
      subscription_id: this.subscriptionId,
      invoice_id: this.invoiceId,
      amount: this.amount,
      currency: this.currency,
    };
    if (this.retriesExhausted) body.retries_exhausted = true;

    const rawBody = JSON.stringify(body);
    return { rawBody, signature: signWebhookBody(rawBody, secret) };
  }
}