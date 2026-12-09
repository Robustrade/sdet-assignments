import {
  ChargeRequest,
  ChargeResult,
  PaymentProvider,
  ProviderTimeoutError,
} from '../../src/payments/PaymentProvider';

type Scripted =
  | { kind: 'succeed' }
  | { kind: 'decline'; reason: string }
  /** chargedAnyway: the provider took the money but the answer never reached us. */
  | { kind: 'timeout'; chargedAnyway: boolean }
  /** The answer is held until the test releases it (to stage races). */
  | { kind: 'held'; answer: Promise<'succeed' | 'decline'> };

export interface HeldCharge {
  succeed(): void;
  decline(): void;
}

/**
 * Test double for the payment provider.
 *
 * - Outcomes are scripted per call (succeed / decline / timeout); default is succeed.
 * - `charge` is a jest.fn, so tests can assert call count and exact arguments.
 * - Behaves like a real provider on idempotency: a key that already has a final
 *   outcome gets that same outcome back and is NOT charged again.
 * - `charges` lists the calls where money actually moved, so tests can prove
 *   "never charged twice" rather than just "called once".
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly charge = jest.fn((request: ChargeRequest) => this.respond(request));
  readonly charges: ChargeRequest[] = [];

  private readonly script: Scripted[] = [];
  private fallback: Scripted = { kind: 'succeed' };
  private readonly finalOutcomes = new Map<string, ChargeResult>();
  private sequence = 0;

  willSucceed(): this {
    this.script.push({ kind: 'succeed' });
    return this;
  }

  willDecline(reason = 'card_declined'): this {
    this.script.push({ kind: 'decline', reason });
    return this;
  }

  willTimeout(options: { chargedAnyway?: boolean } = {}): this {
    this.script.push({ kind: 'timeout', chargedAnyway: options.chargedAnyway ?? false });
    return this;
  }

  /** The next call waits until the test calls succeed() or decline() on the returned handle. */
  holdNext(): HeldCharge {
    let release!: (answer: 'succeed' | 'decline') => void;
    const answer = new Promise<'succeed' | 'decline'>((resolve) => (release = resolve));
    this.script.push({ kind: 'held', answer });
    return { succeed: () => release('succeed'), decline: () => release('decline') };
  }

  /** Resolves once the provider has received `count` calls in total. */
  async waitForCalls(count: number): Promise<void> {
    for (let i = 0; i < 1000 && this.charge.mock.calls.length < count; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (this.charge.mock.calls.length < count) throw new Error(`provider received ${this.charge.mock.calls.length} calls, expected ${count}`);
  }

  /** Outcome for every call once the script is used up. */
  alwaysDecline(reason = 'card_declined'): this {
    this.fallback = { kind: 'decline', reason };
    return this;
  }

  get calls(): ChargeRequest[] {
    return this.charge.mock.calls.map(([request]) => request);
  }

  callsWithKey(idempotencyKey: string): ChargeRequest[] {
    return this.calls.filter((c) => c.idempotencyKey === idempotencyKey);
  }

  private async respond(request: ChargeRequest): Promise<ChargeResult> {
    const known = this.finalOutcomes.get(request.idempotencyKey);
    if (known) return known; // idempotent replay: same answer, no new charge

    const next = this.script.shift() ?? this.fallback;
    switch (next.kind) {
      case 'succeed':
        return this.recordSuccess(request);
      case 'decline': {
        const result: ChargeResult = { outcome: 'declined', reason: next.reason };
        this.finalOutcomes.set(request.idempotencyKey, result);
        return result;
      }
      case 'timeout':
        if (next.chargedAnyway) this.recordSuccess(request);
        throw new ProviderTimeoutError();
      case 'held': {
        const answer = await next.answer;
        if (answer === 'succeed') return this.recordSuccess(request);
        const result: ChargeResult = { outcome: 'declined', reason: 'card_declined' };
        this.finalOutcomes.set(request.idempotencyKey, result);
        return result;
      }
    }
  }

  private recordSuccess(request: ChargeRequest): ChargeResult {
    this.sequence += 1;
    const result: ChargeResult = { outcome: 'succeeded', providerPaymentId: `pp_${this.sequence}` };
    this.finalOutcomes.set(request.idempotencyKey, result);
    this.charges.push(request);
    return result;
  }
}
