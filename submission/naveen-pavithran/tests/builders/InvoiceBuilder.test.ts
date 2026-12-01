
import { InvoiceBuilder } from './InvoiceBuilder';

describe('InvoiceBuilder', () => {

    it('should create an invoice with default values', () => {

        const invoice = new InvoiceBuilder().build();

        expect(invoice.id).toBe('INV-101');
        expect(invoice.subscriptionId).toBe('SUB-101');
        expect(invoice.amount).toBe(999);
        expect(invoice.currency).toBe('INR');
        expect(invoice.status).toBe('pending');
        expect(invoice.createdAt).toBeInstanceOf(Date);

    });

    it('should override default values using builder methods', () => {

        const invoice = new InvoiceBuilder()
            .withId('INV-202')
            .withSubscriptionId('SUB-202')
            .withAmount(1999)
            .withCurrency('USD')
            .withStatus('paid')
            .build();

        expect(invoice.id).toBe('INV-202');
        expect(invoice.subscriptionId).toBe('SUB-202');
        expect(invoice.amount).toBe(1999);
        expect(invoice.currency).toBe('USD');
        expect(invoice.status).toBe('paid');

    });

});
