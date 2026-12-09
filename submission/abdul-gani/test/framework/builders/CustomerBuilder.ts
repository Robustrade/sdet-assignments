export interface CustomerSeed {
  id: string;
  email: string;
  paymentMethodIds: string[];
}

/** Builder: a valid customer with one card by default; tests change only what matters. */
export class CustomerBuilder {
  private seed: CustomerSeed = {
    id: 'cust_001',
    email: 'cust_001@example.com',
    paymentMethodIds: ['pm_test_visa_4242'],
  };

  withId(id: string): this {
    this.seed = { ...this.seed, id, email: `${id}@example.com` };
    return this;
  }

  withPaymentMethods(...ids: string[]): this {
    this.seed = { ...this.seed, paymentMethodIds: ids };
    return this;
  }

  build(): CustomerSeed {
    return { ...this.seed, paymentMethodIds: [...this.seed.paymentMethodIds] };
  }
}

export const aCustomer = () => new CustomerBuilder();
