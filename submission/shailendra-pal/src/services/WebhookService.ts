import Database from 'better-sqlite3';

import {
    Payment,
    PaymentStatus
} from '../models/types';

import {
    BillingService
} from './BillingService';

export interface WebhookEventPayload {

    event_id: string;

    event_type:
    | 'payment.succeeded'
    | 'payment.failed'
    | 'payment.refunded';

    subscription_id: string;

    idempotency_key: string;

    provider_reference: string;

    amount: number;

    currency: string;

}

type WebhookOutcome =
    | 'processed'
    | 'duplicate'
    | 'ignored';

export class WebhookError extends Error {

    constructor(
        public readonly statusCode: number,
        message: string
    ) {
        super(message);
        this.name = 'WebhookError';
    }

}

export class WebhookService {

    constructor(
        private readonly db: Database.Database,
        private readonly billing: BillingService
    ) { }

    public audit(
        eventId: string | null,
        outcome: string
    ): void {

        this.db.prepare(`
            INSERT INTO delivery_audit (
                event_id,
                outcome
            )
            VALUES (?, ?)
        `).run(eventId, outcome);

    }

    public validate(payload: unknown): WebhookEventPayload {

        if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload)
        ) {
            throw new WebhookError(
                400,
                'Invalid webhook payload'
            );
        }

        const event = payload as Record<string, unknown>;

        const requiredFields = [
            'event_id',
            'event_type',
            'subscription_id',
            'idempotency_key',
            'provider_reference',
            'currency'
        ];

        for (const field of requiredFields) {

            const value = event[field];

            if (
                typeof value !== 'string' ||
                !value.trim()
            ) {

                throw new WebhookError(
                    400,
                    `Missing or invalid field: ${field}`
                );

            }

        }

        if (
            typeof event.amount !== 'number' ||
            !Number.isSafeInteger(event.amount) ||
            event.amount <= 0
        ) {

            throw new WebhookError(
                400,
                'Invalid payment amount'
            );

        }

        if (![
            'payment.succeeded',
            'payment.failed',
            'payment.refunded'
        ].includes(event.event_type as string)) {

            throw new WebhookError(
                400,
                'Unsupported event type'
            );

        }

        return event as unknown as WebhookEventPayload;

    }

    public process(
        event: WebhookEventPayload
    ): WebhookOutcome {

        try {

            return this.db.transaction(() => {

                // Check whether the event was already processed
                const existing = this.db.prepare(`
                    SELECT event_id
                    FROM webhook_events
                    WHERE event_id = ?
                `).get(event.event_id);

                if (existing) {

                    this.audit(
                        event.event_id,
                        'duplicate'
                    );

                    return 'duplicate';

                }

                const subscription = this.db.prepare(`
                    SELECT id FROM subscriptions
                    WHERE id = ?
                `).get(event.subscription_id);

                if (!subscription) {

                    throw new WebhookError(
                        404,
                        'Subscription not found'
                    );

                }

                // Find payment belonging to this subscription
                const payment = this.db.prepare(`
                    SELECT p.*
                    FROM payments p
                    JOIN invoices i
                        ON p.invoice_id = i.id
                    WHERE p.idempotency_key = ?
                    AND i.subscription_id = ?
                `).get(
                    event.idempotency_key,
                    event.subscription_id
                ) as Payment | undefined;

                if (!payment) {

                    throw new WebhookError(
                        404,
                        'Payment not found'
                    );

                }

                if (
                    payment.amount !== event.amount ||
                    payment.currency !== event.currency
                ) {

                    throw new WebhookError(
                        409,
                        'Payment amount or currency mismatch'
                    );

                }

                if (
                    payment.provider_reference &&
                    payment.provider_reference !==
                    event.provider_reference
                ) {

                    throw new WebhookError(
                        409,
                        'Provider reference mismatch'
                    );

                }

                let outcome: WebhookOutcome = 'processed';

                if (event.event_type === 'payment.refunded') {

                    outcome = this.processRefund(payment);

                } else if (
                    payment.status !== PaymentStatus.PENDING
                ) {

                    // Finalized attempts must not be overwritten
                    outcome = 'ignored';

                } else {

                    this.billing.finalizePayment(
                        event.subscription_id,
                        payment,
                        {
                            provider_reference:
                                event.provider_reference,

                            status:
                                event.event_type ===
                                    'payment.succeeded'
                                    ? 'succeeded'
                                    : 'failed',

                            amount: event.amount,

                            currency: event.currency
                        }
                    );

                }

                // Record the event in the same transaction
                this.db.prepare(`
                    INSERT INTO webhook_events (
                        event_id,
                        subscription_id,
                        event_type,
                        processing_status
                    )
                    VALUES (?, ?, ?, ?)
                `).run(
                    event.event_id,
                    event.subscription_id,
                    event.event_type,
                    outcome
                );

                this.audit(event.event_id, outcome);

                return outcome;

            })();

        } catch (error) {

            // Original transaction has already rolled back.
            // Audit the failed delivery separately.
            this.audit(event.event_id, 'failed');

            throw error;

        }

    }

    private processRefund(
        payment: Payment
    ): WebhookOutcome {

        if (payment.status === PaymentStatus.REFUNDED) {

            return 'ignored';

        }

        if (payment.status !== PaymentStatus.SUCCEEDED) {

            throw new WebhookError(
                409,
                'Only successful payments can be refunded'
            );

        }

        this.db.prepare(`
            UPDATE payments
            SET status = ?
            WHERE id = ?
        `).run(
            PaymentStatus.REFUNDED,
            payment.id
        );

        return 'processed';

    }

}
