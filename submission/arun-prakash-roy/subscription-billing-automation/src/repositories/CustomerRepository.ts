import type Database from "better-sqlite3";
import type { Customer } from "../types/billing.types.js";

export class CustomerRepository {
  constructor(private database: Database.Database) {}

  create(customer: Customer): void {
    this.database
      .prepare("INSERT INTO customers (id, email) VALUES (?, ?)")
      .run(customer.id, customer.email);
  }

  findById(id: string): Customer | undefined {
    const row = this.database
      .prepare("SELECT id, email FROM customers WHERE id = ?")
      .get(id) as Customer | undefined;
    return row;
  }
}
