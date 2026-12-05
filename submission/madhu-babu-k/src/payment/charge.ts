import type { InvoiceStatus } from '../repositories/InvoiceRepository';
import { PaymentTimeoutError, type ChargeRequest, type ChargeResult, type PaymentProvider } from './PaymentProvider';

export type ChargeOutcome = ChargeResult | 'timeout';

/** A timeout is an expected outcome (A6). Any other provider error propagates. */
export async function chargeOrTimeout(provider: PaymentProvider, request: ChargeRequest): Promise<ChargeOutcome> {
  try {
    return await provider.charge(request);
  } catch (err) {
    if (err instanceof PaymentTimeoutError) return 'timeout';
    throw err;
  }
}

export function invoiceStatusFor(outcome: ChargeOutcome): InvoiceStatus {
  if (outcome === 'timeout') return 'pending';
  return outcome.status === 'succeeded' ? 'paid' : 'failed';
}
