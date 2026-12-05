import { SEED } from '../../../src/db/seed';

type Field = 'customerId' | 'planId' | 'paymentMethodId';

/** Valid by default (Alice, basic, her own card). Scenarios change only what matters to them. */
export class CreateSubscriptionBuilder {
  private fields: Record<string, unknown> = {
    customerId: SEED.alice.customerId,
    planId: 'basic',
    paymentMethodId: SEED.alice.paymentMethodId,
  };

  forPlan(planId: string): this {
    return this.with('planId', planId);
  }

  /** Uses the customer and their own payment method. */
  forCustomer(customer: { customerId: string; paymentMethodId: string | null }): this {
    return this.with('customerId', customer.customerId).with('paymentMethodId', customer.paymentMethodId);
  }

  withPaymentMethod(paymentMethodId: string): this {
    return this.with('paymentMethodId', paymentMethodId);
  }

  /** Any value, including the wrong type, for malformed-request scenarios. */
  with(field: Field, value: unknown): this {
    this.fields[field] = value;
    return this;
  }

  without(field: Field): this {
    delete this.fields[field];
    return this;
  }

  build(): Record<string, unknown> {
    return { ...this.fields };
  }
}

export const aSubscriptionRequest = () => new CreateSubscriptionBuilder();
