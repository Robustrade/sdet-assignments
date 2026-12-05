import {
    PaymentRequest,
    PaymentTimeoutError
} from '../../src/providers/PaymentProvider';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Mock Payment Provider', () => {

    let provider: MockPaymentProvider;
    let request: PaymentRequest;

    beforeEach(() => {

        provider = new MockPaymentProvider();

        request = {
            customer_id: 'cust_001',
            subscription_id: 'sub_001',
            invoice_id: 'inv_001',
            payment_method_id: 'pm_001',
            amount: 4900,
            currency: 'USD',
            idempotency_key: 'inv_001_attempt_1'
        };

    });

    test('should process a successful payment', async () => {

        provider.setNextOutcome('succeeded');

        const result = await provider.charge(request);

        expect(result).toMatchObject({
            status: 'succeeded',
            amount: 4900,
            currency: 'USD'
        });

        expect(result.provider_reference).toBeDefined();

        expect(provider.getSuccessfulChargeCount()).toBe(1);

    });

    test('should simulate a failed payment', async () => {

        provider.setNextOutcome('failed');

        const result = await provider.charge(request);

        expect(result.status).toBe('failed');
        expect(result.failure_reason).toBe('card_declined');

        expect(provider.getSuccessfulChargeCount()).toBe(0);

    });

    test('should simulate a timeout before processing', async () => {

        provider.setNextOutcome('timeout');

        await expect(
            provider.charge(request)
        ).rejects.toThrow(PaymentTimeoutError);

        expect(provider.getSuccessfulChargeCount()).toBe(0);

        expect(
            await provider.getPayment(request.idempotency_key)
        ).toBeUndefined();

    });

    test('should return the same result for a duplicate request', async () => {

        const firstResult = await provider.charge(request);

        const secondResult = await provider.charge(request);

        expect(secondResult).toEqual(firstResult);

        expect(provider.charge).toHaveBeenCalledTimes(2);

        expect(provider.getSuccessfulChargeCount()).toBe(1);

    });

    test('should allow a new attempt after a failed payment', async () => {

        provider.setNextOutcome('failed');

        const firstResult = await provider.charge(request);

        provider.setNextOutcome('succeeded');

        const secondResult = await provider.charge({
            ...request,
            idempotency_key: 'inv_001_attempt_2'
        });

        expect(firstResult.status).toBe('failed');

        expect(secondResult.status).toBe('succeeded');

        expect(provider.getSuccessfulChargeCount()).toBe(1);

        expect(secondResult.provider_reference)
            .not.toBe(firstResult.provider_reference);

    });

    test('should retry safely after an unprocessed timeout', async () => {

        provider.setNextOutcome('timeout');

        await expect(
            provider.charge(request)
        ).rejects.toThrow(PaymentTimeoutError);

        provider.setNextOutcome('succeeded');

        const result = await provider.charge(request);

        expect(result.status).toBe('succeeded');

        expect(provider.getSuccessfulChargeCount()).toBe(1);

    });

    test('should recover a payment processed before timeout', async () => {

        provider.setNextOutcome('timeout_after_charge');

        await expect(
            provider.charge(request)
        ).rejects.toThrow(PaymentTimeoutError);

        const recoveredPayment = await provider.getPayment(
            request.idempotency_key
        );

        expect(recoveredPayment?.status).toBe('succeeded');

        const retryResult = await provider.charge(request);

        expect(retryResult).toEqual(recoveredPayment);

        expect(provider.getSuccessfulChargeCount()).toBe(1);

    });

    test('should verify payment provider request arguments', async () => {

        await provider.charge(request);

        expect(provider.charge).toHaveBeenCalledWith({
            customer_id: 'cust_001',
            subscription_id: 'sub_001',
            invoice_id: 'inv_001',
            payment_method_id: 'pm_001',
            amount: 4900,
            currency: 'USD',
            idempotency_key: 'inv_001_attempt_1'
        });

        expect(provider.charge).toHaveBeenCalledTimes(1);

    });

    test('should reject the same key with a different amount', async () => {

        await provider.charge(request);

        await expect(
            provider.charge({
                ...request,
                amount: 1900
            })
        ).rejects.toThrow('Idempotency key conflict');

        expect(provider.getSuccessfulChargeCount()).toBe(1);

    });

    test('should not share payment history between instances', async () => {

        await provider.charge(request);

        const anotherProvider = new MockPaymentProvider();

        expect(
            anotherProvider.getSuccessfulChargeCount()
        ).toBe(0);

        expect(
            await anotherProvider.getPayment(
                request.idempotency_key
            )
        ).toBeUndefined();

    });

});
