
import type {
    PaymentEvent,
    PaymentEventType
} from '../../src/domain/PaymentEvent';

export class PaymentEventBuilder {

    private paymentEvent: PaymentEvent = {
        eventId: 'EVT-101',
        type: 'payment.succeeded',
        subscriptionId: 'SUB-101',
        invoiceId: 'INV-101',
        amount: 999,
        currency: 'INR'
    };

    withEventId(eventId: string): this {
        this.paymentEvent.eventId = eventId;
        return this;
    }

    withType(type: PaymentEventType): this {
        this.paymentEvent.type = type;
        return this;
    }

    withSubscriptionId(subscriptionId: string): this {
        this.paymentEvent.subscriptionId = subscriptionId;
        return this;
    }

    withInvoiceId(invoiceId: string): this {
        this.paymentEvent.invoiceId = invoiceId;
        return this;
    }

    withAmount(amount: number): this {
        this.paymentEvent.amount = amount;
        return this;
    }

    withCurrency(currency: string): this {
        this.paymentEvent.currency = currency;
        return this;
    }

    build(): PaymentEvent {
        return { ...this.paymentEvent };
    }
}
