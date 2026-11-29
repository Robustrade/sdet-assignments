
import type { SubscriptionRecord } from '../../src/repositories/subscriptionRepository';

let customerCounter = 0;
let subscriptionCounter = 0;
let eventCounter = 0;

export interface CustomerTestData {
  id: string;
}

export class CustomerBuilder {
  private customer: CustomerTestData = {
    id: `customer_test_${++customerCounter}`,
  };

  withId(id: string): this {
    this.customer.id = id;
    return this;
  }

  build(): CustomerTestData {
    return { ...this.customer };
  }
}

export class SubscriptionBuilder {
  private subscription: SubscriptionRecord = {
    id: `subscription_test_${++subscriptionCounter}`,
    customerId: 'customer_test_default',
    plan: 'basic',
    status: 'trialing',
    priceCents: 99900,
    trialDays: 7,
    retryCount: 0,
  };

  withId(id: string): this {
    this.subscription.id = id;
    return this;
  }

  forCustomer(customer: CustomerTestData): this {
    this.subscription.customerId = customer.id;
    return this;
  }

  withPlan(
    plan: string,
    priceCents: number,
    trialDays: number
  ): this {
    this.subscription.plan = plan;
    this.subscription.priceCents = priceCents;
    this.subscription.trialDays = trialDays;
    return this;
  }

  withStatus(status: string): this {
    this.subscription.status = status;
    return this;
  }

  withRetryCount(retryCount: number): this {
    this.subscription.retryCount = retryCount;
    return this;
  }

  build(): SubscriptionRecord {
    return { ...this.subscription };
  }
}

export class WebhookPayloadBuilder {
  private payload = {
    event_id: `event_test_${++eventCounter}`,
    event_type: 'payment.succeeded',
    subscription_id: 'subscription_test_default',
  };

  withEventId(eventId: string): this {
    this.payload.event_id = eventId;
    return this;
  }

  withEventType(eventType: string): this {
    this.payload.event_type = eventType;
    return this;
  }

  forSubscription(subscriptionId: string): this {
    this.payload.subscription_id = subscriptionId;
    return this;
  }

  build() {
    return { ...this.payload };
  }
}
