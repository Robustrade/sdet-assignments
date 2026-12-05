import { randomUUID } from 'node:crypto';

import {
    WebhookEventPayload
} from '../../src/services/WebhookService';

import {
    Payment
} from '../../src/models/types';

export class WebhookEventBuilder {

    private payload: WebhookEventPayload = {
        event_id: `evt_${randomUUID()}`,
        event_type: 'payment.succeeded',
        subscription_id: 'sub_001',
        idempotency_key: 'payment_attempt_1',
        provider_reference: 'pay_001',
        amount: 4900,
        currency: 'USD'
    };

    public withEventId(eventId: string): this {

        this.payload.event_id = eventId;

        return this;

    }

    public withEventType(
        eventType: WebhookEventPayload['event_type']
    ): this {

        this.payload.event_type = eventType;

        return this;

    }

    public withSubscriptionId(
        subscriptionId: string
    ): this {

        this.payload.subscription_id = subscriptionId;

        return this;

    }

    public withIdempotencyKey(key: string): this {

        this.payload.idempotency_key = key;

        return this;

    }

    public withProviderReference(
        reference: string
    ): this {

        this.payload.provider_reference = reference;

        return this;

    }

    public withAmount(amount: number): this {

        this.payload.amount = amount;

        return this;

    }

    public withCurrency(currency: string): this {

        this.payload.currency = currency;

        return this;

    }

    public fromPayment(
        subscriptionId: string,
        payment: Payment
    ): this {

        if (!payment.provider_reference) {

            throw new Error(
                'Payment provider reference is required'
            );

        }

        this.payload.subscription_id = subscriptionId;

        this.payload.idempotency_key =
            payment.idempotency_key;

        this.payload.provider_reference =
            payment.provider_reference;

        this.payload.amount = payment.amount;

        this.payload.currency = payment.currency;

        return this;

    }

    public build(): WebhookEventPayload {

        return { ...this.payload };

    }

}
