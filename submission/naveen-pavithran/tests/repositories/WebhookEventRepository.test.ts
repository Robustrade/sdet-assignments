
import { createDatabase } from '../../src/database/database';
import { WebhookEventRepository } from '../../src/repositories/WebhookEventRepository';
import { PaymentEventBuilder } from '../builders/PaymentEventBuilder';

describe('WebhookEventRepository', () => {
    it('should save and retrieve a webhook event', async () => {
        const db = await createDatabase();
        const repository = new WebhookEventRepository(db);

        const event = new PaymentEventBuilder().build();

        repository.save(event);

        const savedEvent = repository.findById(event.eventId);

        expect(savedEvent).not.toBeNull();
        expect(savedEvent?.eventId).toBe(event.eventId);
        expect(savedEvent?.type).toBe(event.type);
        expect(savedEvent?.processingStatus).toBe('received');
        expect(savedEvent?.deliveryCount).toBe(1);

        db.close();
    });

    it('should return null for an unknown event ID', async () => {
        const db = await createDatabase();
        const repository = new WebhookEventRepository(db);

        expect(repository.findById('UNKNOWN-EVENT')).toBeNull();

        db.close();
    });

    it('should update the processing status', async () => {
        const db = await createDatabase();
        const repository = new WebhookEventRepository(db);
        const event = new PaymentEventBuilder().build();

        repository.save(event);
        repository.updateProcessingStatus(event.eventId, 'processed');

        const savedEvent = repository.findById(event.eventId);

        expect(savedEvent?.processingStatus).toBe('processed');
        expect(savedEvent?.processedAt).toBeInstanceOf(Date);

        db.close();
    });

    it('should increment delivery count for duplicate deliveries', async () => {
        const db = await createDatabase();
        const repository = new WebhookEventRepository(db);
        const event = new PaymentEventBuilder().build();

        repository.save(event);
        repository.incrementDeliveryCount(event.eventId);

        const savedEvent = repository.findById(event.eventId);

        expect(savedEvent?.deliveryCount).toBe(2);
        expect(repository.count()).toBe(1);

        db.close();
    });

    it('should not create a second record for the same event ID', async () => {
        const db = await createDatabase();
        const repository = new WebhookEventRepository(db);
        const event = new PaymentEventBuilder().build();

        repository.save(event);

        expect(() => repository.save(event)).toThrow();
        expect(repository.count()).toBe(1);

        db.close();
    });
});
