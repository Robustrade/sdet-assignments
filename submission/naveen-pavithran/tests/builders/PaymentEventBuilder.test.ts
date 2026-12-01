
import { PaymentEventBuilder } from './PaymentEventBuilder';

describe('PaymentEventBuilder', () => {

    it('should create a payment event with default values', () => {

        const event = new PaymentEventBuilder().build();

        expect(event.eventId).toBe('EVT-101');
        expect(event.type).toBe('payment.succeeded');
        expect(event.subscriptionId).toBe('SUB-101');
        expect(event.invoiceId).toBe('INV-101');
        expect(event.amount).toBe(999);
        expect(event.currency).toBe('INR');

    });

    it('should override default values using builder methods', () => {

        const event = new PaymentEventBuilder()
            .withEventId('EVT-202')
            .withType('payment.failed')
            .withSubscriptionId('SUB-202')
            .withInvoiceId('INV-202')
            .withAmount(1999)
            .withCurrency('USD')
            .build();

        expect(event.eventId).toBe('EVT-202');
        expect(event.type).toBe('payment.failed');
        expect(event.subscriptionId).toBe('SUB-202');
        expect(event.invoiceId).toBe('INV-202');
        expect(event.amount).toBe(1999);
        expect(event.currency).toBe('USD');

    });

});
