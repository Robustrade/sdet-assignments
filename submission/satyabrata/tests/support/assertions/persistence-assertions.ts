import { expect } from 'vitest';
import type { Db } from '../../../src/persistence/db';
import type { Repositories } from '../../../src/persistence/repositories';
import type { SubscriptionStatus } from '../../../src/domain/state-machine';
import type { InvoiceStatus } from '../../../src/persistence/rows';

const TABLES = [
  'subscriptions',
  'invoices',
  'payment_attempts',
  'webhook_events',
  'audit_events',
  'notifications',
] as const;

export type DbSnapshot = Record<(typeof TABLES)[number], unknown[]>;

/**
 * Persistence verification through the repositories. `snapshot()` / `expectUnchangedSince()`
 * prove that a rejected request or ignored webhook wrote NOTHING — compared row by row, not by
 * a count that a compensating insert+delete could fool.
 */
export class PersistenceAssertions {
  constructor(
    private readonly db: Db,
    private readonly repos: Repositories,
  ) {}

  snapshot(): DbSnapshot {
    return Object.fromEntries(
      TABLES.map((t) => [t, this.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]),
    ) as DbSnapshot;
  }

  expectUnchangedSince(before: DbSnapshot): void {
    expect(this.snapshot()).toEqual(before);
  }

  expectEmpty(): void {
    for (const [table, rows] of Object.entries(this.snapshot())) {
      expect(rows, `${table} should be empty`).toEqual([]);
    }
  }

  expectStatus(subscriptionId: string, status: SubscriptionStatus): void {
    expect(this.repos.subscriptions.getById(subscriptionId).status).toBe(status);
  }

  expectInvoiceStatuses(subscriptionId: string, statuses: InvoiceStatus[]): void {
    expect(this.repos.invoices.listBySubscription(subscriptionId).map((i) => i.status)).toEqual(statuses);
  }

  expectAttemptOutcomes(subscriptionId: string, outcomes: string[]): void {
    expect(this.repos.attempts.listBySubscription(subscriptionId).map((a) => a.outcome)).toEqual(outcomes);
  }

  /** The lifecycle path as recorded by the audit log, e.g. ['trialing', 'active', 'canceled']. */
  expectStatusPath(subscriptionId: string, path: SubscriptionStatus[]): void {
    const statuses = this.repos.audit
      .listBySubscription(subscriptionId)
      .filter((e) => e.from_status !== e.to_status)
      .map((e) => e.to_status);
    expect(statuses).toEqual(path);
  }

  expectNotifications(subscriptionId: string, kinds: string[]): void {
    expect(this.repos.notifications.listBySubscription(subscriptionId).map((n) => n.kind)).toEqual(kinds);
  }

  expectWebhookEvent(eventId: string, expected: { result: 'processed' | 'ignored'; reason?: string | null; received_count?: number }): void {
    const row = this.repos.webhookEvents.find(eventId);
    expect(row, `webhook_events row for ${eventId}`).toBeDefined();
    expect(row).toMatchObject(expected);
  }

  expectNoWebhookEvent(eventId: string): void {
    expect(this.repos.webhookEvents.find(eventId)).toBeUndefined();
  }
}
