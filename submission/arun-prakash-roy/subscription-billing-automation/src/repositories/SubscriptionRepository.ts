import type Database from "better-sqlite3";
import type { Subscription } from "../types/billing.types.js";

interface SubscriptionRow {
  id: string;
  customer_id: string;
  plan: Subscription["plan"];
  status: Subscription["status"];
  payment_method_id: string;
  created_at: string;
  updated_at: string;
  trial_ends_at: string | null;
  canceled_at: string | null;
}

export class SubscriptionRepository {
  constructor(private database: Database.Database) {}

  create(subscription: Subscription): void {
    this.database
      .prepare(
        `
        INSERT INTO subscriptions (
          id, customer_id, plan, status, payment_method_id,
          created_at, updated_at, trial_ends_at, canceled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        subscription.id,
        subscription.customerId,
        subscription.plan,
        subscription.status,
        subscription.paymentMethodId,
        subscription.createdAt,
        subscription.updatedAt,
        subscription.trialEndsAt,
        subscription.canceledAt
      );
  }

  findById(id: string): Subscription | undefined {
    const row = this.database
      .prepare("SELECT * FROM subscriptions WHERE id = ?")
      .get(id) as SubscriptionRow | undefined;
    return row ? this.mapRow(row) : undefined;
  }

  count(): number {
    const result = this.database
      .prepare("SELECT COUNT(*) AS count FROM subscriptions")
      .get() as { count: number };
    return result.count;
  }

  updateStatus(
    id: string,
    status: Subscription["status"],
    updatedAt: string,
    canceledAt: string | null = null
  ): void {
    this.database
      .prepare(
        `
        UPDATE subscriptions
        SET status = ?, updated_at = ?, canceled_at = ?
        WHERE id = ?
      `
      )
      .run(status, updatedAt, canceledAt, id);
  }

  updatePlan(id: string, plan: Subscription["plan"], updatedAt: string): void {
    this.database
      .prepare("UPDATE subscriptions SET plan = ?, updated_at = ? WHERE id = ?")
      .run(plan, updatedAt, id);
  }

  private mapRow(row: SubscriptionRow): Subscription {
    return {
      id: row.id,
      customerId: row.customer_id,
      plan: row.plan,
      status: row.status,
      paymentMethodId: row.payment_method_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      trialEndsAt: row.trial_ends_at,
      canceledAt: row.canceled_at,
    };
  }
}
