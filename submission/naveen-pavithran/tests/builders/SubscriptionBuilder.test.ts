
import { SubscriptionBuilder } from './SubscriptionBuilder';

describe('SubscriptionBuilder', () => {

    it('should create a subscription with default values', () => {

        const subscription = new SubscriptionBuilder().build();

        expect(subscription.id).toBe('SUB-101');
        expect(subscription.customerId).toBe('CUST-101');
        expect(subscription.plan).toBe('basic');
        expect(subscription.paymentMethodId).toBe('PM-101');
        expect(subscription.status).toBe('trialing');

        expect(subscription.createdAt).toBeInstanceOf(Date);
        expect(subscription.updatedAt).toBeInstanceOf(Date);
    });

    it('should override default values using builder methods', () => {

        const subscription = new SubscriptionBuilder()
            .withId('SUB-202')
            .withCustomerId('CUST-202')
            .withPlan('pro')
            .withPaymentMethodId('PM-202')
            .withStatus('active')
            .build();

        expect(subscription.id).toBe('SUB-202');
        expect(subscription.customerId).toBe('CUST-202');
        expect(subscription.plan).toBe('pro');
        expect(subscription.paymentMethodId).toBe('PM-202');
        expect(subscription.status).toBe('active');
    });

});
