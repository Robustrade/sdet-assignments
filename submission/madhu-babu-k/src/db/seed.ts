import type { Database } from 'better-sqlite3';

/** Seeded customers and payment methods (A3). The API never creates these. */
export const SEED = {
  alice: { customerId: 'cus_alice', paymentMethodId: 'pm_alice_visa' },
  bob: { customerId: 'cus_bob', paymentMethodId: 'pm_bob_mastercard' },
} as const;

export function seed(db: Database): void {
  const customer = db.prepare('INSERT INTO customers (id, name) VALUES (?, ?)');
  const pm = db.prepare('INSERT INTO payment_methods (id, customer_id) VALUES (?, ?)');
  db.transaction(() => {
    customer.run(SEED.alice.customerId, 'Alice');
    pm.run(SEED.alice.paymentMethodId, SEED.alice.customerId);
    customer.run(SEED.bob.customerId, 'Bob');
    pm.run(SEED.bob.paymentMethodId, SEED.bob.customerId);
  })();
}
