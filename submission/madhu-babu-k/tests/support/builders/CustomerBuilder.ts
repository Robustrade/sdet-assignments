import type { Database } from 'better-sqlite3';

export interface TestCustomer {
  customerId: string;
  name: string;
  paymentMethodId: string | null;
}

let counter = 0;

/** Extra customers beyond the seed (A3: the API never creates them, so tests insert them directly). */
export class CustomerBuilder {
  private readonly n = ++counter;
  private customer: TestCustomer = {
    customerId: `cus_test_${this.n}`,
    name: `Test Customer ${this.n}`,
    paymentMethodId: `pm_test_${this.n}`,
  };

  named(name: string): this {
    this.customer.name = name;
    return this;
  }

  withoutPaymentMethod(): this {
    this.customer.paymentMethodId = null;
    return this;
  }

  build(): TestCustomer {
    return { ...this.customer };
  }

  insert(db: Database): TestCustomer {
    const c = this.build();
    db.prepare('INSERT INTO customers (id, name) VALUES (?, ?)').run(c.customerId, c.name);
    if (c.paymentMethodId) {
      db.prepare('INSERT INTO payment_methods (id, customer_id) VALUES (?, ?)').run(c.paymentMethodId, c.customerId);
    }
    return c;
  }
}

export const aCustomer = () => new CustomerBuilder();
