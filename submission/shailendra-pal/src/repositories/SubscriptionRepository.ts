import Database from 'better-sqlite3';

import {
    Subscription,
    SubscriptionStatus,
    PlanType
} from '../models/types';



export class SubscriptionRepository {

    constructor(
        private readonly db: Database.Database
    ) { }

    public create(subscription: Subscription): Subscription {

        this.db.prepare(`
            INSERT INTO subscriptions (
                id,
                customer_id,
                plan,
                status,
                payment_method_id,
                trial_end,
                next_billing_date,
                failed_attempts,
                created_at,
                updated_at
            )
            VALUES (
                @id,
                @customer_id,
                @plan,
                @status,
                @payment_method_id,
                @trial_end,
                @next_billing_date,
                @failed_attempts,
                @created_at,
                @updated_at
            )
        `).run(subscription);

        return subscription;

    }

    public findById(id: string): Subscription | undefined {

        return this.db.prepare(`
            SELECT * FROM subscriptions
            WHERE id = ?
        `).get(id) as Subscription | undefined;

    }

    public updateStatus(
        id: string,
        status: SubscriptionStatus,
        nextBillingDate: string | null,
        updatedAt: string
    ): void {

        this.db.prepare(`
            UPDATE subscriptions
            SET status = ?,
                next_billing_date = ?,
                updated_at = ?
            WHERE id = ?
        `).run(
            status,
            nextBillingDate,
            updatedAt,
            id
        );

    }

    public updatePlan(
        subscriptionId: string,
        plan: PlanType,
        updatedAt: string
    ): void {

        this.db.prepare(`
        UPDATE subscriptions
        SET plan = ?,
            updated_at = ?
        WHERE id = ?
    `).run(
            plan,
            updatedAt,
            subscriptionId
        );

    }

}
