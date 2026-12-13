import type { CustomerRepository } from "../../ports/customer-repository.js";
import type { SqliteDatabase } from "../database/database.js";

export class SqliteCustomerRepository implements CustomerRepository {
  constructor(private readonly database: SqliteDatabase) {}

  exists(customerId: string): boolean {
    const customer = this.database.connection
      .prepare("SELECT 1 FROM customers WHERE id = ?")
      .get(customerId);
    return customer !== undefined;
  }

  add(customerId: string): void {
    this.database.connection
      .prepare("INSERT INTO customers (id) VALUES (?)")
      .run(customerId);
  }
}
