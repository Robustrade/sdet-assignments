import type { CustomerSeed } from './CustomerBuilder';

export type SubscriptionRequestBody = Record<string, unknown>;

/**
 * Builder for POST /subscriptions bodies. Valid by default; `without` / `with`
 * produce the invalid variants validation tests need, without hand-written literals.
 */
export class SubscriptionRequestBuilder {
  private body: SubscriptionRequestBody = {
    customer_id: 'cust_001',
    plan: 'basic',
    payment_method_id: 'pm_test_visa_4242',
  };

  forCustomer(customer: CustomerSeed): this {
    const [firstMethod] = customer.paymentMethodIds;
    return this.with('customer_id', customer.id).with('payment_method_id', firstMethod);
  }

  onPlan(plan: string): this {
    return this.with('plan', plan);
  }

  withPaymentMethod(id: string): this {
    return this.with('payment_method_id', id);
  }

  with(field: string, value: unknown): this {
    this.body = { ...this.body, [field]: value };
    return this;
  }

  without(field: string): this {
    const rest = { ...this.body };
    delete rest[field];
    this.body = rest;
    return this;
  }

  build(): SubscriptionRequestBody {
    return { ...this.body };
  }
}

export const aSubscriptionRequest = () => new SubscriptionRequestBuilder();
