
import type { Database } from 'sql.js';
import type { Subscription } from '../domain/Subscription';

export class SubscriptionRepository {

    constructor(private db: Database) { }

    save(subscription: Subscription): void {

        this.db.run(
            `INSERT INTO subscriptions (
                id,
                customer_id,
                plan,
                payment_method_id,
                status,
                created_at,
                updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                subscription.id,
                subscription.customerId,
                subscription.plan,
                subscription.paymentMethodId,
                subscription.status,
                subscription.createdAt.toISOString(),
                subscription.updatedAt.toISOString()
            ]
        );
    }

    findById(id: string): Subscription | null {

        const result = this.db.exec(
            'SELECT * FROM subscriptions WHERE id = ?',
            [id]
        );

        if (result.length === 0 || result[0].values.length === 0) {
            return null;
        }

        const row = result[0].values[0];

        return {
            id: row[0] as string,
            customerId: row[1] as string,
            plan: row[2] as Subscription['plan'],
            paymentMethodId: row[3] as string,
            status: row[4] as Subscription['status'],
            createdAt: new Date(row[5] as string),
            updatedAt: new Date(row[6] as string)
        };
    }

    updateStatus(
        id: string,
        status: Subscription['status']
    ): void {

        this.db.run(
            `UPDATE subscriptions
             SET status = ?, updated_at = ?
             WHERE id = ?`,
            [status, new Date().toISOString(), id]
        );
    }

    count(): number {

        const result = this.db.exec(
            'SELECT COUNT(*) FROM subscriptions'
        );

        return result[0].values[0][0] as number;
    }
}
