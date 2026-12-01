
import { MockPaymentProvider } from '../../src/payment/MockPaymentProvider';
import type { ChargeRequest } from '../../src/payment/PaymentProvider';

describe('MockPaymentProvider', () => {

    let provider: MockPaymentProvider;

    const chargeRequest: ChargeRequest = {
        customerId: 'CUST-101',
        paymentMethodId: 'PM-101',
        amount: 999,
        currency: 'INR',
        invoiceId: 'INV-101',
        idempotencyKey: 'KEY-101'
    };

    beforeEach(() => {
        provider = new MockPaymentProvider();
    });

    it('should return a successful payment response', async () => {

        const result = await provider.charge(chargeRequest);

        expect(result.success).toBe(true);
        expect(result.transactionId).toBe('TXN-101');

    });

    it('should return a failed payment response', async () => {

        provider.setPaymentSuccess(false);

        const result = await provider.charge(chargeRequest);

        expect(result.success).toBe(false);
        expect(result.failureReason).toBe('Insufficient funds');

    });

    it('should record the payment request', async () => {

        await provider.charge(chargeRequest);

        expect(provider.getChargeRequests()).toHaveLength(1);
        expect(provider.getChargeRequests()[0]).toEqual(chargeRequest);

    });

    it('should track the number of payment calls', async () => {

        await provider.charge(chargeRequest);
        await provider.charge(chargeRequest);

        expect(provider.getChargeCallCount()).toBe(2);

    });

});
