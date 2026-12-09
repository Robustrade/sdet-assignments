import type { Db } from './schema';
import type { WebhookResult } from './rows';

export interface IncomingEvent {
  event_id: string;
  type: string;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

/**
 * Records every webhook delivery. Idempotency is enforced by the database:
 * the partial UNIQUE index on event_id lets exactly one delivery per event be
 * processed; every later delivery is still stored, with result = 'duplicate'.
 */
export class WebhookEventRepository {
  constructor(private readonly db: Db) {}

  /** Returns the row id when this delivery may be processed, or null when it is a duplicate. */
  claim(event: IncomingEvent, at: Date): number | null {
    const insert = this.db.prepare(
      `INSERT INTO webhook_events (event_id, type, subscription_id, invoice_id, amount, currency, result, received_at)
       VALUES (@event_id, @type, @subscription_id, @invoice_id, @amount, @currency, @result, @received_at)`,
    );
    const row = { ...event, received_at: at.toISOString() };
    try {
      return Number(insert.run({ ...row, result: 'processing' }).lastInsertRowid);
    } catch (error) {
      if (isUniqueViolation(error)) {
        insert.run({ ...row, result: 'duplicate' });
        return null;
      }
      throw error;
    }
  }

  finish(rowId: number, result: Exclude<WebhookResult, 'processing' | 'duplicate'>, detail: string | null): void {
    this.db.prepare('UPDATE webhook_events SET result = ?, detail = ? WHERE id = ?').run(result, detail, rowId);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    String((error as { code: unknown }).code).startsWith('SQLITE_CONSTRAINT')
  );
}
