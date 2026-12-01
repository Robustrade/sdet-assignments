import { createDatabase } from '../../src/database/database';
import { SubscriptionRepository } from '../../src/repositories/SubscriptionRepository';
import { SubscriptionService, type CreateSubscriptionRequest } from '../../src/services/SubscriptionService';
import { InvoiceRepository } from '../../src/repositories/InvoiceRepository';
import { MockPaymentProvider } from '../../src/payment/MockPaymentProvider';

describe('SubscriptionService', () => {

    it('should activate subscription when payment succeeds', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(true);

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-201',
            plan: 'pro',
            paymentMethodId: 'PM-201'
        });

        const result = await service.processPayment(subscription.id);

        expect(result.status).toBe('active');

        const savedSubscription =
            subscriptionRepository.findById(subscription.id);

        expect(savedSubscription?.status).toBe('active');

        const invoices =
            invoiceRepository.findBySubscriptionId(subscription.id);

        expect(invoices).toHaveLength(1);
        expect(invoices[0].status).toBe('paid');
        expect(invoices[0].amount).toBe(4900);

        expect(paymentProvider.getChargeCallCount()).toBe(1);

        db.close();
    });

    it('should move subscription to past_due when payment fails', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(false);

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-202',
            plan: 'basic',
            paymentMethodId: 'PM-202'
        });

        const result = await service.processPayment(subscription.id);

        expect(result.status).toBe('past_due');

        const savedSubscription =
            subscriptionRepository.findById(subscription.id);

        expect(savedSubscription?.status).toBe('past_due');

        const invoices =
            invoiceRepository.findBySubscriptionId(subscription.id);

        expect(invoices).toHaveLength(1);
        expect(invoices[0].status).toBe('failed');

        expect(paymentProvider.getChargeCallCount()).toBe(1);

        db.close();
    });

    it('should create a subscription in trialing state', async () => {
        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            repository,
            invoiceRepository,
            paymentProvider
        );

        const request: CreateSubscriptionRequest = {
            customerId: 'CUST-101',
            plan: 'basic',
            paymentMethodId: 'PM-101'
        };

        const subscription = service.createSubscription(request);

        expect(subscription.id).toBeDefined();
        expect(subscription.status).toBe('trialing');
        expect(subscription.customerId).toBe('CUST-101');
        expect(subscription.plan).toBe('basic');

        db.close();
    });

    it('should persist the created subscription', async () => {
        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            repository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-102',
            plan: 'pro',
            paymentMethodId: 'PM-102'
        });

        const savedSubscription = repository.findById(subscription.id);

        expect(savedSubscription).toEqual(subscription);
        expect(repository.count()).toBe(1);

        db.close();
    });

    it('should reject an empty customer ID', async () => {
        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            repository,
            invoiceRepository,
            paymentProvider
        );

        expect(() =>
            service.createSubscription({
                customerId: '',
                plan: 'basic',
                paymentMethodId: 'PM-103'
            })
        ).toThrow('Customer ID is required');

        expect(repository.count()).toBe(0);

        db.close();
    });

    it('should reject an empty payment method ID', async () => {
        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            repository,
            invoiceRepository,
            paymentProvider
        );

        expect(() =>
            service.createSubscription({
                customerId: 'CUST-104',
                plan: 'basic',
                paymentMethodId: ''
            })
        ).toThrow('Payment method ID is required');

        expect(repository.count()).toBe(0);

        db.close();
    });

    it('should reject an unknown plan', async () => {
        const db = await createDatabase();
        const repository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            repository,
            invoiceRepository,
            paymentProvider
        );

        const invalidRequest = {
            customerId: 'CUST-105',
            plan: 'enterprise',
            paymentMethodId: 'PM-105'
        } as unknown as CreateSubscriptionRequest;

        expect(() =>
            service.createSubscription(invalidRequest)
        ).toThrow('Invalid subscription plan');

        expect(repository.count()).toBe(0);

        db.close();
    });

    it('should activate a past_due subscription when retry payment succeeds', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(false);

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-301',
            plan: 'basic',
            paymentMethodId: 'PM-301'
        });

        await service.processPayment(subscription.id);

        paymentProvider.setPaymentSuccess(true);

        const result = await service.retryPayment(subscription.id);

        expect(result.status).toBe('active');
        expect(paymentProvider.getChargeCallCount()).toBe(2);

        db.close();
    });

    it('should reject retry when subscription is not past_due', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-302',
            plan: 'basic',
            paymentMethodId: 'PM-302'
        });

        await expect(
            service.retryPayment(subscription.id)
        ).rejects.toThrow('Payment retry is only allowed for past_due subscriptions');

        expect(paymentProvider.getChargeCallCount()).toBe(0);

        db.close();
    });

    it('should cancel an active subscription', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-303',
            plan: 'basic',
            paymentMethodId: 'PM-303'
        });

        await service.processPayment(subscription.id);

        const result = service.cancelSubscription(subscription.id);

        expect(result.status).toBe('canceled');

        const savedSubscription =
            subscriptionRepository.findById(subscription.id);

        expect(savedSubscription?.status).toBe('canceled');

        db.close();
    });

    it('should reject cancellation when transition is invalid', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(false);

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-304',
            plan: 'basic',
            paymentMethodId: 'PM-304'
        });

        await service.processPayment(subscription.id);

        expect(() => service.cancelSubscription(subscription.id))
            .toThrow('Invalid subscription transition');

        expect(
            subscriptionRepository.findById(subscription.id)?.status
        ).toBe('past_due');

        db.close();
    });

    it('should cancel a past_due subscription when retries are exhausted', async () => {
        const db = await createDatabase();
        const subscriptionRepository = new SubscriptionRepository(db);
        const invoiceRepository = new InvoiceRepository(db);
        const paymentProvider = new MockPaymentProvider();

        paymentProvider.setPaymentSuccess(false);

        const service = new SubscriptionService(
            subscriptionRepository,
            invoiceRepository,
            paymentProvider
        );

        const subscription = service.createSubscription({
            customerId: 'CUST-305',
            plan: 'basic',
            paymentMethodId: 'PM-305'
        });

        await service.processPayment(subscription.id);

        const result = service.exhaustRetries(subscription.id);

        expect(result.status).toBe('canceled');

        expect(
            subscriptionRepository.findById(subscription.id)?.status
        ).toBe('canceled');

        db.close();
    });
});