import { randomUUID } from "node:crypto";
import type { Customer } from "../src/types/billing.types.js";

export class CustomerBuilder {
  private customer: Customer = {
    id: `cust_${randomUUID()}`,
    email: `customer-${randomUUID()}@example.com`,
  };

  withId(id: string): this {
    this.customer.id = id;
    return this;
  }

  withEmail(email: string): this {
    this.customer.email = email;
    return this;
  }

  build(): Customer {
    return { ...this.customer };
  }
}
