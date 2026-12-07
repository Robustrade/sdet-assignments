import type { CustomerSeed } from './customer-builder';

/**
 * Builder for POST /subscriptions bodies.
 *   aSubscriptionRequest().for(customer).onPlan('pro').build()
 *   aSubscriptionRequest().for(customer).without('plan').build()   // validation scenarios
 */
export interface SubscriptionRequestBody {
  customer_id?: unknown;
  plan?: unknown;
  payment_method_id?: unknown;
  [extra: string]: unknown;
}

export class SubscriptionRequestBuilder {
  private body: SubscriptionRequestBody = { plan: 'basic' };

  for(customer: CustomerSeed): this {
    this.body.customer_id = customer.id;
    this.body.payment_method_id = customer.paymentMethods[0]?.id;
    return this;
  }

  onPlan(plan: string): this {
    this.body.plan = plan;
    return this;
  }

  withCustomerId(id: unknown): this {
    this.body.customer_id = id;
    return this;
  }

  withPaymentMethod(id: unknown): this {
    this.body.payment_method_id = id;
    return this;
  }

  without(field: keyof SubscriptionRequestBody): this {
    delete this.body[field as string];
    return this;
  }

  build(): SubscriptionRequestBody {
    return { ...this.body };
  }
}

export const aSubscriptionRequest = () => new SubscriptionRequestBuilder();
