import { PaymentOutcome, ProviderCharge } from '../domain/types';
// Adapter contract keeps business logic independent from a specific payment vendor.
export interface PaymentProvider {
    charge(request: ProviderCharge): Promise<{
        outcome: 'success' | 'decline';
        reference?: string;
    }>;
}
// Test double: outcome is configurable and every attempted charge is captured for assertions.
export class MockPaymentProvider implements PaymentProvider {
    readonly calls: ProviderCharge[] = [];
    private outcome: PaymentOutcome = 'success';
    setOutcome(outcome: PaymentOutcome): void { this.outcome = outcome; }
    async charge(request: ProviderCharge): Promise<{
        outcome: 'success' | 'decline';
        reference?: string;
    }> {
        this.calls.push({ ...request });
        if (this.outcome === 'timeout')
            throw new Error('Payment provider timed out');
        return this.outcome === 'success' ? { outcome: 'success', reference: `pay_${this.calls.length}` } : { outcome: 'decline' };
    }
}
