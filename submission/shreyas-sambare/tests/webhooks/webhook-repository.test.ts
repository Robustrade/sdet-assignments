import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/database';
import { WebhookRepository } from '../../src/repositories/webhook-repository';

describe('Webhook Repository', () => {
  const repository = new WebhookRepository();

  beforeEach(() => {
    db.prepare('DELETE FROM webhook_events').run();
  });

  const event = {
    event_id: 'evt_001',
    type: 'payment.succeeded' as const,
    subscription_id: 'sub_001',
    invoice_id: 'inv_001',
    amount: 1000,
    currency: 'INR'
  };

  it('should save a new webhook event', () => {
    expect(repository.save(event)).toBe(true);
  });

  it('should ignore duplicate webhook events', () => {
    repository.save(event);

    expect(repository.save(event)).toBe(false);
  });

  it('should persist only one record for duplicate events', () => {
    repository.save(event);
    repository.save(event);

    const result = db.prepare(`
      SELECT COUNT(*) AS count
      FROM webhook_events
      WHERE event_id = ?
    `).get(event.event_id) as { count: number };

    expect(result.count).toBe(1);
  });
});