
import { WebhookEventRepository } from '../src/repositories/webhookEventRepository';

describe('Additional Webhook Event Repository Tests', () => {
  let repository: WebhookEventRepository;

  beforeEach(() => {
    repository = new WebhookEventRepository();
  });

  const createEvent = (id: string, eventType: string) => ({
    id,
    eventType,
    subscriptionId: `sub_${id}`,
    processedAt: new Date('2026-01-01T10:00:00Z'),
  });

  test('should save and retrieve a webhook event', () => {
    const event = createEvent('event_001', 'payment.succeeded');

    repository.save(event);

    expect(repository.findById('event_001')).toEqual(event);
  });

  test('should return undefined for unknown event', () => {
    expect(repository.findById('unknown_event')).toBeUndefined();
  });

  test('should identify an already saved event', () => {
    const event = createEvent('event_002', 'payment.succeeded');

    repository.save(event);

    expect(repository.exists('event_002')).toBe(true);
  });

  test('should identify an event that has not been saved', () => {
    expect(repository.exists('event_003')).toBe(false);
  });

  test('should keep different webhook events independent', () => {
    const first = createEvent('event_004', 'payment.succeeded');
    const second = createEvent('event_005', 'payment.failed');

    repository.save(first);
    repository.save(second);

    expect(repository.findById('event_004')).toEqual(first);
    expect(repository.findById('event_005')).toEqual(second);
  });

  test('should preserve event type when retrieving event', () => {
    const event = createEvent('event_006', 'payment.refunded');

    repository.save(event);

    expect(repository.findById('event_006')?.eventType).toBe(
      'payment.refunded'
    );
  });

  test('should overwrite event with the same ID', () => {
    const event = createEvent('event_007', 'payment.failed');

    repository.save(event);

    const updated = {
      ...event,
      eventType: 'payment.succeeded',
    };

    repository.save(updated);

    expect(repository.findById('event_007')).toEqual(updated);
  });
});
