import type { Database } from 'better-sqlite3';

/** Read-only: customers and payment methods are seeded (A3). */
export class CustomerRepository {
  constructor(private readonly db: Database) {}

  exists(customerId: string): boolean {
    return this.db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId) !== undefined;
  }

  /** The owning customer id, or undefined if the payment method does not exist. */
  paymentMethodOwner(paymentMethodId: string): string | undefined {
    const row = this.db.prepare('SELECT customer_id AS owner FROM payment_methods WHERE id = ?').get(paymentMethodId) as
      | { owner: string }
      | undefined;
    return row?.owner;
  }
}
