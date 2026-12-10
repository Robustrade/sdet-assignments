import crypto from 'crypto';
import { CreateSubscriptionInput, WebhookPayload } from '../../src/service/billingService';
import { WebhookEventType } from '../../src/service/types';

export class SubscriptionRequestBuilder {
  private payload: CreateSubscriptionInput = {
    customer_id: 'cust_001',
    plan: 'pro',
    payment_method_id: 'pm_test_visa_4242',
  };

  forCustomer(customerId: string): this {
    this.payload.customer_id = customerId;
    return this;
  }

  withPlan(plan: string): this {
    this.payload.plan = plan;
    return this;
  }

  withPaymentMethod(pmId: string): this {
    this.payload.payment_method_id = pmId;
    return this;
  }

  withoutCustomer(): this {
    delete this.payload.customer_id;
    return this;
  }

  withoutPaymentMethod(): this {
    delete this.payload.payment_method_id;
    return this;
  }

  build(): CreateSubscriptionInput {
    return { ...this.payload };
  }
}

export class WebhookPayloadBuilder {
  private payload: WebhookPayload = {
    event_id: `evt_${crypto.randomUUID().slice(0, 8)}`,
    type: 'payment.succeeded',
    subscription_id: 'sub_001',
    invoice_id: `inv_${crypto.randomUUID().slice(0, 8)}`,
    amount: 4900,
    currency: 'USD',
  };

  withEventId(eventId: string): this {
    this.payload.event_id = eventId;
    return this;
  }

  ofType(type: WebhookEventType): this {
    this.payload.type = type;
    return this;
  }

  forSubscription(subscriptionId: string): this {
    this.payload.subscription_id = subscriptionId;
    return this;
  }

  forInvoice(invoiceId: string): this {
    this.payload.invoice_id = invoiceId;
    return this;
  }

  withAmount(amountCents: number): this {
    this.payload.amount = amountCents;
    return this;
  }

  build(): WebhookPayload {
    return { ...this.payload };
  }
}