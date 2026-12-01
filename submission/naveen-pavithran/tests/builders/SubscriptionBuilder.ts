
import type {
    Subscription,
    SubscriptionPlan,
    SubscriptionStatus
} from '../../src/domain/Subscription';

export class SubscriptionBuilder {

    private subscription: Subscription = {
        id: 'SUB-101',
        customerId: 'CUST-101',
        plan: 'basic',
        paymentMethodId: 'PM-101',
        status: 'trialing',
        createdAt: new Date(),
        updatedAt: new Date()
    };

    withId(id: string): this {
        this.subscription.id = id;
        return this;
    }

    withCustomerId(customerId: string): this {
        this.subscription.customerId = customerId;
        return this;
    }

    withPlan(plan: SubscriptionPlan): this {
        this.subscription.plan = plan;
        return this;
    }

    withPaymentMethodId(paymentMethodId: string): this {
        this.subscription.paymentMethodId = paymentMethodId;
        return this;
    }

    withStatus(status: SubscriptionStatus): this {
        this.subscription.status = status;
        return this;
    }

    build(): Subscription {
        return { ...this.subscription };
    }
}
