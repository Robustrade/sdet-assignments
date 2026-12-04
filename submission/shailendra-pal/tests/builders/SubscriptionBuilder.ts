import {
    CreateSubscriptionRequest,
    PlanType
} from '../../src/models/types';

export class SubscriptionBuilder {

    private payload: CreateSubscriptionRequest = {
        customer_id: 'cust_001',
        plan: PlanType.PRO,
        payment_method_id: 'pm_001',
        trial: true
    };

    public withCustomerId(customerId: string): this {

        this.payload.customer_id = customerId;

        return this;

    }

    public withPlan(plan: PlanType): this {

        this.payload.plan = plan;

        return this;

    }

    public withPaymentMethod(paymentMethod: string): this {

        this.payload.payment_method_id = paymentMethod;

        return this;

    }

    public withTrial(trial: boolean): this {

        this.payload.trial = trial;

        return this;

    }

    public build(): CreateSubscriptionRequest {

        return { ...this.payload };

    }

}
