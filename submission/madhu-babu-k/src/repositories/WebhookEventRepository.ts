import type { Database } from 'better-sqlite3';

export type WebhookOutcome = 'applied' | 'stale' | 'ignored';

export class WebhookEventRepository {
  constructor(private readonly db: Database) {}

  /** Inserts the event row; returns false if the event_id already exists (the deduplication guard). */
  insertIfNew(eventId: string, type: string, payload: string, receivedAt: string): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO webhook_events (event_id, type, payload, outcome, received_at)
         VALUES (?, ?, ?, 'applied', ?)`,
      )
      .run(eventId, type, payload, receivedAt);
    return result.changes === 1;
  }

  setOutcome(eventId: string, outcome: WebhookOutcome): void {
    this.db.prepare('UPDATE webhook_events SET outcome = ? WHERE event_id = ?').run(outcome, eventId);
  }
}
