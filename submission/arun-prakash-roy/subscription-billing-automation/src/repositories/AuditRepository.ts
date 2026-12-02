import type Database from "better-sqlite3";
import type { AuditEvent } from "../types/billing.types.js";

export class AuditRepository {
  constructor(private database: Database.Database) {}

  record(
    subscriptionId: string,
    previousStatus: string | null,
    newStatus: string,
    reason: string
  ): void {
    this.database
      .prepare(`
        INSERT INTO audit_events (
          subscription_id, previous_status, new_status, reason, created_at
        ) VALUES (?, ?, ?, ?, ?)
      `)
      .run(
        subscriptionId,
        previousStatus,
        newStatus,
        reason,
        new Date().toISOString()
      );
  }

  findBySubscription(subscriptionId: string): AuditEvent[] {
    return this.database
      .prepare(`
        SELECT
          previous_status AS previousStatus,
          new_status AS newStatus,
          reason,
          created_at AS createdAt
        FROM audit_events
        WHERE subscription_id = ?
        ORDER BY id
      `)
      .all(subscriptionId) as AuditEvent[];
  }

  countForSubscription(subscriptionId: string): number {
    const result = this.database
      .prepare(
        "SELECT COUNT(*) AS count FROM audit_events WHERE subscription_id = ?"
      )
      .get(subscriptionId) as { count: number };
    return result.count;
  }
}
