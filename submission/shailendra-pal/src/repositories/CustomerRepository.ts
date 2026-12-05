import Database from 'better-sqlite3';

export class CustomerRepository {

    constructor(
        private readonly db: Database.Database
    ) { }

    public exists(customerId: string): boolean {

        const customer = this.db.prepare(`
            SELECT id
            FROM customers
            WHERE id = ?
        `).get(customerId);

        return customer !== undefined;

    }

    public ownsPaymentMethod(
        customerId: string,
        paymentMethodId: string
    ): boolean {

        const paymentMethod = this.db.prepare(`
            SELECT id
            FROM payment_methods
            WHERE id = ?
            AND customer_id = ?
        `).get(
            paymentMethodId,
            customerId
        );

        return paymentMethod !== undefined;

    }

}
