import type { CustomerSeed } from './CustomerBuilder';

type Field = 'customer_id' | 'plan' | 'payment_method_id';

export class SubscriptionRequestBuilder {
  private body: Record<string, unknown> = { plan: 'pro' };

  forCustomer(customer: CustomerSeed): this {
    this.body.customer_id = customer.id;
    this.body.payment_method_id = customer.paymentMethodIds[0];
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

  withCustomerId(id: string): this {
    this.body.customer_id = id;
    return this;
  }

  without(field: Field): this {
    delete this.body[field];
    return this;
  }

  with(field: Field, value: unknown): this {
    this.body[field] = value;
    return this;
  }

  build(): Record<string, unknown> {
    return { ...this.body };
  }
}

export const aSubscriptionRequest = () => new SubscriptionRequestBuilder();
