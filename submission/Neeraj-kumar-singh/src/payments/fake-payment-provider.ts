import type { ChargeRequest, ChargeResult, PaymentProvider } from '../domain/types.js';

/** Configurable test double. Records arguments and replays a scripted queue. */
export class FakePaymentProvider implements PaymentProvider {
  readonly calls: ChargeRequest[] = [];
  private readonly queue: ChargeResult[] = [];
  private readonly errorQueue: Error[] = [];
  private defaultResult: ChargeResult = { outcome: 'succeeded', providerRef: 'ch_default' };

  enqueue(result: ChargeResult): this {
    this.queue.push(result);
    return this;
  }

  setDefault(result: ChargeResult): this {
    this.defaultResult = result;
    return this;
  }

  enqueueError(error: Error): this {
    this.errorQueue.push(error);
    return this;
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    this.calls.push(structuredClone(request));
    const error = this.errorQueue.shift();
    if (error) {
      throw error;
    }
    return this.queue.shift() ?? this.defaultResult;
  }
}

export function chargeSucceeded(providerRef = 'ch_ok'): ChargeResult {
  return { outcome: 'succeeded', providerRef };
}

export function chargeDeclined(reason = 'card_declined'): ChargeResult {
  return { outcome: 'declined', providerRef: 'ch_declined', reason };
}

export function chargeTimeout(): ChargeResult {
  return { outcome: 'timeout' };
}
