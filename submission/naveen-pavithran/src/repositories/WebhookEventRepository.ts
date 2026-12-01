
import type { Database } from 'sql.js';
import type { PaymentEvent } from '../domain/PaymentEvent';

export type WebhookProcessingStatus =
    | 'received'
    | 'processed'
    | 'ignored'
    | 'failed';

export interface StoredWebhookEvent extends PaymentEvent {
    processingStatus: WebhookProcessingStatus;
    deliveryCount: number;
    processedAt?: Date;
}

export class WebhookEventRepository {
    constructor(private db: Database) { }

    save(event: PaymentEvent): void {
        this.db.run(
            `INSERT INTO webhook_events (
        event_id,
        type,
        subscription_id,
        invoice_id,
        amount,
        currency,
        processing_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                event.eventId,
                event.type,
                event.subscriptionId,
                event.invoiceId,
                event.amount,
                event.currency,
                'received'
            ]
        );
    }

    findById(eventId: string): StoredWebhookEvent | null {
        const result = this.db.exec(
            'SELECT * FROM webhook_events WHERE event_id = ?',
            [eventId]
        );

        if (result.length === 0 || result[0].values.length === 0) {
            return null;
        }

        const row = result[0].values[0];

        return {
            eventId: row[0] as string,
            type: row[1] as PaymentEvent['type'],
            subscriptionId: row[2] as string,
            invoiceId: row[3] as string,
            amount: row[4] as number,
            currency: row[5] as string,
            processingStatus: row[6] as WebhookProcessingStatus,
            deliveryCount: row[7] as number,
            processedAt: row[8] ? new Date(row[8] as string) : undefined
        };
    }

    updateProcessingStatus(
        eventId: string,
        status: WebhookProcessingStatus
    ): void {
        const processedAt =
            status === 'processed' ? new Date().toISOString() : null;

        this.db.run(
            `UPDATE webhook_events
       SET processing_status = ?, processed_at = ?
       WHERE event_id = ?`,
            [status, processedAt, eventId]
        );
    }

    incrementDeliveryCount(eventId: string): void {
        this.db.run(
            `UPDATE webhook_events
       SET delivery_count = delivery_count + 1
       WHERE event_id = ?`,
            [eventId]
        );
    }

    count(): number {
        const result = this.db.exec(
            'SELECT COUNT(*) FROM webhook_events'
        );

        return result[0].values[0][0] as number;
    }
}
