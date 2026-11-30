
import { InvoiceRepository } from '../src/repositories/invoiceRepository';

describe('Additional Invoice Repository Tests', () => {
  let repository: InvoiceRepository;

  beforeEach(() => {
    repository = new InvoiceRepository();
  });

  test('should save and retrieve an invoice', () => {
    const invoice = {
      id: 'invoice_001',
      subscriptionId: 'subscription_001',
      amount: 99900,
      status: 'pending',
    } as any;

    repository.save(invoice);

    expect(repository.findById('invoice_001')).toEqual(invoice);
  });

  test('should return undefined for unknown invoice', () => {
    expect(repository.findById('unknown_invoice')).toBeUndefined();
  });

  test('should update an existing invoice', () => {
    const invoice = {
      id: 'invoice_002',
      subscriptionId: 'subscription_001',
      amount: 99900,
      status: 'pending',
    } as any;

    repository.save(invoice);

    const updatedInvoice = {
      ...invoice,
      status: 'paid',
    };

    repository.save(updatedInvoice);

    expect(repository.findById('invoice_002')?.status).toBe('paid');
  });

  test('should find invoice by idempotency key', () => {
    const invoice = {
      id: 'invoice_003',
      subscriptionId: 'subscription_001',
      amount: 99900,
      status: 'pending',
      idempotencyKey: 'idem_invoice_001',
    } as any;

    repository.save(invoice);

    expect(
      repository.findByIdempotencyKey('idem_invoice_001')
    ).toEqual(invoice);
  });

  test('should return undefined for unknown idempotency key', () => {
    expect(
      repository.findByIdempotencyKey('unknown_key')
    ).toBeUndefined();
  });

  test('should preserve invoice data when updating status', () => {
    const invoice = {
      id: 'invoice_004',
      subscriptionId: 'subscription_001',
      amount: 299900,
      status: 'pending',
    } as any;

    repository.save(invoice);

    repository.save({
      ...invoice,
      status: 'paid',
    });

    expect(repository.findById('invoice_004')?.status).toBe('paid');
  });

  test('should keep separate invoices independently', () => {
    const firstInvoice = {
      id: 'invoice_005',
      subscriptionId: 'subscription_001',
      amount: 99900,
      status: 'pending',
    } as any;

    const secondInvoice = {
      id: 'invoice_006',
      subscriptionId: 'subscription_002',
      amount: 299900,
      status: 'paid',
    } as any;

    repository.save(firstInvoice);
    repository.save(secondInvoice);

    expect(repository.findById('invoice_005')).toEqual(firstInvoice);
    expect(repository.findById('invoice_006')).toEqual(secondInvoice);
  });
});
