
import type {
    PaymentProvider,
    ChargeRequest,
    ChargeResult
} from './PaymentProvider';

export class MockPaymentProvider implements PaymentProvider {

    private chargeRequests: ChargeRequest[] = [];

    private shouldSucceed = true;

    setPaymentSuccess(success: boolean): void {
        this.shouldSucceed = success;
    }

    async charge(request: ChargeRequest): Promise<ChargeResult> {

        this.chargeRequests.push(request);

        if (this.shouldSucceed) {
            return {
                success: true,
                transactionId: 'TXN-101'
            };
        }

        return {
            success: false,
            failureReason: 'Insufficient funds'
        };
    }

    getChargeRequests(): ChargeRequest[] {
        return [...this.chargeRequests];
    }

    getChargeCallCount(): number {
        return this.chargeRequests.length;
    }
}
