
import { PaymentRepository } from '../src/repositories/paymentRepository';

describe('Additional Payment Repository Tests', () => {
  let repository: PaymentRepository;

  beforeEach(() => {
    repository = new PaymentRepository();
  });

  const createPayment = (
    id: string,
    invoiceId: string,
    status: 'success' | 'declined' | 'timeout' | 'refunded',
    idempotencyKey?: string
  ) => ({
    id,
    invoiceId,
    subscriptionId: 'sub_001',
    amountCents: 99900,
    status,
    transactionId: `txn_${id}`,
    idempotencyKey,
    createdAt: new Date('2026-01-01T10:00:00Z'),
  });

  test('should save and retrieve a payment', () => {
    const payment = createPayment('pay_001', 'inv_001', 'success');

    repository.save(payment);

    expect(repository.findById('pay_001')).toEqual(payment);
  });

  test('should return undefined for unknown payment', () => {
    expect(repository.findById('unknown_payment')).toBeUndefined();
  });

  test('should find payments by invoice ID', () => {
    const first = createPayment('pay_002', 'inv_002', 'success');
    const second = createPayment('pay_003', 'inv_002', 'declined');

    repository.save(first);
    repository.save(second);

    expect(repository.findByInvoiceId('inv_002')).toHaveLength(2);
  });

  test('should find payment by idempotency key', () => {
    const payment = createPayment(
      'pay_004',
      'inv_004',
      'success',
      'idem_004'
    );

    repository.save(payment);

    expect(repository.findByIdempotencyKey('idem_004')).toEqual(payment);
  });

  test('should return undefined for unknown idempotency key', () => {
    expect(
      repository.findByIdempotencyKey('unknown_key')
    ).toBeUndefined();
  });

  test('should return all saved payments', () => {
    repository.save(createPayment('pay_005', 'inv_005', 'success'));
    repository.save(createPayment('pay_006', 'inv_006', 'refunded'));

    expect(repository.findAll()).toHaveLength(2);
  });

  test('should delete a payment successfully', () => {
    const payment = createPayment('pay_007', 'inv_007', 'success');

    repository.save(payment);

    expect(repository.delete('pay_007')).toBe(true);
    expect(repository.findById('pay_007')).toBeUndefined();
    expect(repository.findAll()).toHaveLength(0);
  });
});
