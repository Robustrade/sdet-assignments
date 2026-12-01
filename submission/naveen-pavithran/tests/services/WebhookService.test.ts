
import { createDatabase } from '../../src/database/database';
import { SubscriptionRepository } from '../../src/repositories/SubscriptionRepository';
import { InvoiceRepository } from '../../src/repositories/InvoiceRepository';
import { WebhookEventRepository } from '../../src/repositories/WebhookEventRepository';
import { MockPaymentProvider } from '../../src/payment/MockPaymentProvider';
import { SubscriptionService } from '../../src/services/SubscriptionService';
import { WebhookService } from '../../src/services/WebhookService';
import type { PaymentEvent } from '../../src/domain/PaymentEvent';

describe('WebhookService', () => {
    it('should process a duplicate webhook only once', async () => {
        const db = await createDatabase();

        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const webhookEventRepository = new WebhookEventRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(false);

        const subscriptionService = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = subscriptionService.createSubscription({
            customerId: 'CUST-WEB-101',
            plan: 'basic',
            paymentMethodId: 'PM-WEB-101'
        });

        await subscriptionService.processPayment(subscription.id);

        const invoice = invoiceRepository.findBySubscriptionId(subscription.id)[0];

        const webhookService = new WebhookService(
            subscriptionRepository,
            invoiceRepository,
            webhookEventRepository
        );

        const event: PaymentEvent = {
            eventId: 'EVT-DUP-101',
            type: 'payment.failed',
            subscriptionId: subscription.id,
            invoiceId: invoice.id,
            amount: invoice.amount,
            currency: invoice.currency
        };

        webhookService.processEvent(event);
        webhookService.processEvent(event);

        expect(webhookEventRepository.count()).toBe(1);
        expect(
            webhookEventRepository.findById(event.eventId)?.deliveryCount
        ).toBe(2);
        expect(invoiceRepository.count()).toBe(1);
        expect(subscriptionRepository.findById(subscription.id)?.status)
            .toBe('past_due');

        db.close();
    });

    it('should ignore a late payment.failed event after payment succeeded', async () => {
        const db = await createDatabase();

        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const webhookEventRepository = new WebhookEventRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(true);

        const subscriptionService = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = subscriptionService.createSubscription({
            customerId: 'CUST-WEB-102',
            plan: 'pro',
            paymentMethodId: 'PM-WEB-102'
        });

        await subscriptionService.processPayment(subscription.id);

        const invoice = invoiceRepository.findBySubscriptionId(subscription.id)[0];

        const webhookService = new WebhookService(
            subscriptionRepository,
            invoiceRepository,
            webhookEventRepository
        );

        const lateFailureEvent: PaymentEvent = {
            eventId: 'EVT-LATE-102',
            type: 'payment.failed',
            subscriptionId: subscription.id,
            invoiceId: invoice.id,
            amount: invoice.amount,
            currency: invoice.currency
        };

        webhookService.processEvent(lateFailureEvent);

        expect(subscriptionRepository.findById(subscription.id)?.status)
            .toBe('active');
        expect(invoiceRepository.findById(invoice.id)?.status).toBe('paid');
        expect(
            webhookEventRepository.findById(lateFailureEvent.eventId)?.processingStatus
        ).toBe('ignored');

        db.close();
    });
});
