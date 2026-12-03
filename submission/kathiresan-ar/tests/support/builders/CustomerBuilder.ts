let seq = 0;

export interface CustomerSeed {
  id: string;
  name: string;
  paymentMethodIds: string[];
}

export class CustomerBuilder {
  private seed: CustomerSeed;

  constructor() {
    seq += 1;
    this.seed = { id: `cust_${String(seq).padStart(3, '0')}`, name: `Customer ${seq}`, paymentMethodIds: [] };
  }

  withId(id: string): this {
    this.seed.id = id;
    return this;
  }

  withPaymentMethod(id: string): this {
    this.seed.paymentMethodIds.push(id);
    return this;
  }

  build(): CustomerSeed {
    const paymentMethodIds = this.seed.paymentMethodIds.length > 0 ? this.seed.paymentMethodIds : [`pm_test_visa_${seq}`];
    return { ...this.seed, paymentMethodIds: [...paymentMethodIds] };
  }
}

export const aCustomer = () => new CustomerBuilder();
