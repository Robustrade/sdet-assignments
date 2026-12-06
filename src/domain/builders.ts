import { Customer, PlanCode, WebhookEvent } from './types';
// Test-data builders keep test setup readable and make individual fields easy to override.
export class CustomerBuilder {
    private value: Customer = { id: 'cust_001', email: 'qa@example.test' };
    withId(id: string): this { this.value.id = id; return this; }
    withEmail(email: string): this { this.value.email = email; return this; }
    build(): Customer { return { ...this.value }; }
}
export class WebhookBuilder {
    private value: WebhookEvent = { eventId: 'evt_default', type: 'payment.succeeded', subscriptionId: 'sub_default', invoiceId: 'inv_default', amount: 4900, currency: 'USD' };
    withEventId(eventId: string): this { this.value.eventId = eventId; return this; }
    withType(type: WebhookEvent['type']): this { this.value.type = type; return this; }
    forSubscription(subscriptionId: string): this { this.value.subscriptionId = subscriptionId; return this; }
    forInvoice(invoiceId: string): this { this.value.invoiceId = invoiceId; return this; }
    withAmount(amount: number): this { this.value.amount = amount; return this; }
    withCurrency(currency: string): this { this.value.currency = currency; return this; }
    build(): WebhookEvent { return { ...this.value }; }
}
export class SubscriptionRequestBuilder {
    private value = { customer_id: 'cust_001', plan: 'pro' as PlanCode, payment_method_id: 'pm_test_visa_4242' };
    forCustomer(customer_id: string): this { this.value.customer_id = customer_id; return this; }
    withPlan(plan: PlanCode): this { this.value.plan = plan; return this; }
    withPaymentMethod(payment_method_id: string): this { this.value.payment_method_id = payment_method_id; return this; }
    build(): {
        customer_id: string;
        plan: PlanCode;
        payment_method_id: string;
    } { return { ...this.value }; }
}
