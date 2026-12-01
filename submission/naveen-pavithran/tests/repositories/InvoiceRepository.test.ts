
import { createDatabase } from '../../src/database/database';
import { InvoiceRepository } from '../../src/repositories/InvoiceRepository';
import { SubscriptionRepository } from '../../src/repositories/SubscriptionRepository';
import { SubscriptionBuilder } from '../builders/SubscriptionBuilder';
import { InvoiceBuilder } from '../builders/InvoiceBuilder';

describe('InvoiceRepository', () => {
    it('should update invoice status to paid', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);

        const subscription = new SubscriptionBuilder().build();
        subscriptionRepository.save(subscription);

        const invoice = new InvoiceBuilder()
            .withSubscriptionId(subscription.id)
            .build();

        invoiceRepository.save(invoice);

        const paidAt = new Date();

        invoiceRepository.updateStatus(invoice.id, 'paid', paidAt);

        const updatedInvoice = invoiceRepository.findById(invoice.id);

        expect(updatedInvoice?.status).toBe('paid');
        expect(updatedInvoice?.paidAt).toEqual(paidAt);

        db.close();
    });

    it('should update invoice status to failed', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);

        const subscription = new SubscriptionBuilder().build();
        subscriptionRepository.save(subscription);

        const invoice = new InvoiceBuilder()
            .withSubscriptionId(subscription.id)
            .build();

        invoiceRepository.save(invoice);

        invoiceRepository.updateStatus(invoice.id, 'failed');

        const updatedInvoice = invoiceRepository.findById(invoice.id);

        expect(updatedInvoice?.status).toBe('failed');
        expect(updatedInvoice?.paidAt).toBeUndefined();

        db.close();
    });
    it('should save and retrieve an invoice', async () => {

        const db = await createDatabase();

        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);

        const subscription = new SubscriptionBuilder().build();
        const invoice = new InvoiceBuilder().build();

        subscriptionRepository.save(subscription);
        invoiceRepository.save(invoice);

        const savedInvoice = invoiceRepository.findById(invoice.id);

        expect(savedInvoice).toEqual(invoice);
        expect(invoiceRepository.count()).toBe(1);

        db.close();
    });

    it('should retrieve all invoices for a subscription', async () => {

        const db = await createDatabase();

        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);

        const subscription = new SubscriptionBuilder().build();

        subscriptionRepository.save(subscription);

        const firstInvoice = new InvoiceBuilder()
            .withId('INV-201')
            .withSubscriptionId(subscription.id)
            .build();

        const secondInvoice = new InvoiceBuilder()
            .withId('INV-202')
            .withSubscriptionId(subscription.id)
            .withAmount(1999)
            .build();

        invoiceRepository.save(firstInvoice);
        invoiceRepository.save(secondInvoice);

        const invoices = invoiceRepository.findBySubscriptionId(subscription.id);

        expect(invoices).toHaveLength(2);
        expect(invoices.map(invoice => invoice.id)).toEqual([
            'INV-201',
            'INV-202'
        ]);

        db.close();
    });

    it('should return null when invoice does not exist', async () => {

        const db = await createDatabase();
        const repository = new InvoiceRepository(db);

        const result = repository.findById('UNKNOWN-ID');

        expect(result).toBeNull();

        db.close();
    });

    it('should reject an invoice with a non-existent subscription', async () => {

        const db = await createDatabase();
        const repository = new InvoiceRepository(db);

        const invoice = new InvoiceBuilder()
            .withSubscriptionId('UNKNOWN-SUB')
            .build();

        expect(() => repository.save(invoice)).toThrow();

        db.close();
    });

});
