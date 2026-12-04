import { db } from '../database/database';
import type { WebhookEvent } from '../models/webhook';

export class WebhookRepository {
  save(event: WebhookEvent): boolean {
    const result = db.prepare(`
      INSERT OR IGNORE INTO webhook_events (event_id, event_type)
      VALUES (?, ?)
    `).run(event.event_id, event.type);

    return result.changes === 1;
  }

  findById(eventId: string) {
    return db.prepare(`
      SELECT * FROM webhook_events WHERE event_id = ?
    `).get(eventId);
  }
}