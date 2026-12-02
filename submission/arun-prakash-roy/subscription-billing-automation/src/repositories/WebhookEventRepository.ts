import type Database from "better-sqlite3";

export class WebhookEventRepository {
  constructor(private database: Database.Database) {}

  exists(eventId: string): boolean {
    return Boolean(
      this.database
        .prepare("SELECT event_id FROM webhook_events WHERE event_id = ?")
        .get(eventId)
    );
  }

  record(
    eventId: string,
    subscriptionId: string,
    invoiceId: string,
    eventType: string,
    processingStatus: "processed" | "duplicate" | "ignored"
  ): void {
    this.database
      .prepare(`
        INSERT INTO webhook_events (
          event_id, subscription_id, invoice_id, event_type,
          processing_status, received_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        eventId,
        subscriptionId,
        invoiceId,
        eventType,
        processingStatus,
        new Date().toISOString()
      );
  }

  recordDuplicateDelivery(eventId: string): void {
    this.database
      .prepare(`
        INSERT INTO webhook_delivery_attempts (event_id, received_at, outcome)
        VALUES (?, ?, 'duplicate')
      `)
      .run(eventId, new Date().toISOString());
  }

  countDuplicateDeliveries(eventId: string): number {
    const result = this.database
      .prepare(`
        SELECT COUNT(*) AS count FROM webhook_delivery_attempts
        WHERE event_id = ? AND outcome = 'duplicate'
      `)
      .get(eventId) as { count: number };
    return result.count;
  }

  count(): number {
    const result = this.database
      .prepare("SELECT COUNT(*) AS count FROM webhook_events")
      .get() as { count: number };
    return result.count;
  }
}
