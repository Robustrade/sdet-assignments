import type { Db } from '../../src/db/connection';

// ---- Webhook payload --------------------------------------------------------
export type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

export interface WebhookPayload {
  event_id: string;
  type: WebhookType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

let seq = 0;

/** PATTERN: Builder. Scenarios read as intent: `webhook().failed().forSubscription(id)`. */
export class WebhookEventBuilder {
  private payload: WebhookPayload = {
    event_id: `evt_${++seq}`,
    type: 'payment.succeeded',
    subscription_id: 'sub_unset',
    invoice_id: `inv_${seq}`,
    amount: 4900,
    currency: 'USD',
  };

  succeeded(): this {
    this.payload.type = 'payment.succeeded';
    return this;
  }
  failed(): this {
    this.payload.type = 'payment.failed';
    return this;
  }
  refunded(): this {
    this.payload.type = 'payment.refunded';
    return this;
  }
  forSubscription(id: string): this {
    this.payload.subscription_id = id;
    return this;
  }
  withEventId(id: string): this {
    this.payload.event_id = id;
    return this;
  }
  withInvoice(id: string): this {
    this.payload.invoice_id = id;
    return this;
  }
  withAmount(amount: number): this {
    this.payload.amount = amount;
    return this;
  }

  build(): WebhookPayload {
    return { ...this.payload };
  }
}

// ---- Create-subscription request --------------------------------------------
export interface CreateSubscriptionRequest {
  customer_id?: string;
  plan?: string;
  payment_method_id?: string;
}

/** PATTERN: Builder for POST /subscriptions bodies (including deliberately invalid ones). */
export class SubscriptionRequestBuilder {
  private body: CreateSubscriptionRequest = {
    customer_id: 'cust_001',
    plan: 'pro',
    payment_method_id: 'pm_test_visa_4242',
  };

  forCustomer(id: string): this {
    this.body.customer_id = id;
    return this;
  }
  onPlan(plan: string): this {
    this.body.plan = plan;
    return this;
  }
  withPaymentMethod(id: string): this {
    this.body.payment_method_id = id;
    return this;
  }
  without(field: keyof CreateSubscriptionRequest): this {
    delete this.body[field];
    return this;
  }

  build(): CreateSubscriptionRequest {
    return { ...this.body };
  }
}

// ---- Customer ---------------------------------------------------------------
export interface CustomerSeed {
  id: string;
  email: string;
}

/** PATTERN: Builder for seeded customers. `.seed(db)` persists; `.build()` only returns data. */
export class CustomerBuilder {
  private data: CustomerSeed = { id: 'cust_001', email: 'cust_001@example.com' };

  withId(id: string): this {
    this.data = { id, email: `${id}@example.com` };
    return this;
  }

  build(): CustomerSeed {
    return { ...this.data };
  }

  seed(db: Db): CustomerSeed {
    const c = this.build();
    db.prepare('INSERT INTO customers (id, email) VALUES (?, ?)').run(c.id, c.email);
    return c;
  }
}

// ---- Short factory helpers --------------------------------------------------
export const webhook = (): WebhookEventBuilder => new WebhookEventBuilder();
export const subscriptionRequest = (): SubscriptionRequestBuilder => new SubscriptionRequestBuilder();
export const customer = (): CustomerBuilder => new CustomerBuilder();
