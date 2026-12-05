import { vi } from 'vitest';
import {
  PaymentTimeoutError,
  type ChargeRequest,
  type ChargeResult,
  type PaymentProvider,
} from '../../../src/payment/PaymentProvider';

type Outcome = { kind: 'succeed' } | { kind: 'decline'; reason: string } | { kind: 'timeout' };

/**
 * Scripted test double for PaymentProvider. Outcomes are queued and played in order;
 * once the queue is empty every charge succeeds. Every call is recorded, including timeouts.
 */
export class MockPaymentProvider implements PaymentProvider {
  private readonly queue: Outcome[] = [];
  private readonly recorded: ChargeRequest[] = [];
  private nextChargeNumber = 1;

  readonly charge = vi.fn(async (request: ChargeRequest): Promise<ChargeResult> => {
    this.recorded.push({ ...request });
    const outcome = this.queue.shift() ?? { kind: 'succeed' };
    if (outcome.kind === 'timeout') throw new PaymentTimeoutError(request.idempotencyKey);
    const chargeId = `ch_mock_${this.nextChargeNumber++}`;
    return outcome.kind === 'succeed'
      ? { status: 'succeeded', chargeId }
      : { status: 'declined', chargeId, reason: outcome.reason };
  });

  willSucceed(): this {
    this.queue.push({ kind: 'succeed' });
    return this;
  }

  willDecline(reason = 'card_declined'): this {
    this.queue.push({ kind: 'decline', reason });
    return this;
  }

  willTimeout(): this {
    this.queue.push({ kind: 'timeout' });
    return this;
  }

  /** Copies of every charge request received, in order. */
  get calls(): readonly ChargeRequest[] {
    return this.recorded;
  }
}
