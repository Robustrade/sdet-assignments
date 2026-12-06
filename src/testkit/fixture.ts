import { InMemoryRepository } from '../infrastructure/repository';
import { MockPaymentProvider } from '../infrastructure/payment-provider';
import { WebhookSignature } from '../infrastructure/signature';
import { SubscriptionService } from '../application/subscription-service';
import { createApp } from '../http/app';
import { CustomerBuilder } from '../domain/builders';
// Shared test fixture wires real application code to isolated in-memory adapters.
export class TestFixture {
    readonly repository = new InMemoryRepository();
    readonly paymentProvider = new MockPaymentProvider();
    readonly signature = new WebhookSignature('assignment-test-secret');
    readonly service = new SubscriptionService(this.repository, this.paymentProvider);
    readonly app = createApp(this.service, this.signature);
    reset(): void {
        this.repository.clear();
        this.paymentProvider.calls.length = 0;
        this.paymentProvider.setOutcome('success');
        const customer = new CustomerBuilder().build();
        this.repository.customers.set(customer.id, customer);
        this.repository.plans.set('basic', { code: 'basic', amount: 1900, currency: 'USD', trialDays: 14, chargeImmediately: false });
        this.repository.plans.set('pro', { code: 'pro', amount: 4900, currency: 'USD', trialDays: 7, chargeImmediately: false });
    }
}
