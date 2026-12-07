/**
 * Builder for seeded customers and their payment methods.
 *   aCustomer().withId('cust_002').withExpiredCard('pm_old').build()
 */
export interface CustomerSeed {
  id: string;
  name: string;
  paymentMethods: { id: string; status: 'valid' | 'expired' }[];
}

let customerSeq = 0;

export class CustomerBuilder {
  private id?: string;
  private name = 'Test Customer';
  private readonly paymentMethods: CustomerSeed['paymentMethods'] = [];

  withId(id: string): this {
    this.id = id;
    return this;
  }

  named(name: string): this {
    this.name = name;
    return this;
  }

  withCard(id: string): this {
    this.paymentMethods.push({ id, status: 'valid' });
    return this;
  }

  withExpiredCard(id: string): this {
    this.paymentMethods.push({ id, status: 'expired' });
    return this;
  }

  build(): CustomerSeed {
    const id = this.id ?? `cust_${String(++customerSeq).padStart(3, '0')}`;
    const paymentMethods = this.paymentMethods.length > 0 ? this.paymentMethods : [{ id: `pm_${id}_visa`, status: 'valid' as const }];
    return { id, name: this.name, paymentMethods };
  }
}

export const aCustomer = () => new CustomerBuilder();
