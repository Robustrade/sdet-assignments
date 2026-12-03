import {
  ProviderTimeoutError,
  type ChargeRequest,
  type ChargeResult,
  type PaymentProvider,
} from '../../src/provider/PaymentProvider';

type Scripted = { kind: 'succeed' } | { kind: 'decline'; code: string } | { kind: 'timeout' };

/**
 * Test double for the payment provider.
 * Outcomes are queued per call (falls back to success) and every call is recorded,
 * so tests can assert on count and on the exact arguments.
 */
export class FakePaymentProvider implements PaymentProvider {
  private readonly recorded: ChargeRequest[] = [];
  private readonly script: Scripted[] = [];
  private chargeSeq = 0;

  willSucceed(): this {
    this.script.push({ kind: 'succeed' });
    return this;
  }

  willDecline(code = 'card_declined'): this {
    this.script.push({ kind: 'decline', code });
    return this;
  }

  willTimeout(): this {
    this.script.push({ kind: 'timeout' });
    return this;
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    this.recorded.push({ ...request });
    const next = this.script.shift() ?? { kind: 'succeed' };
    switch (next.kind) {
      case 'succeed':
        return { outcome: 'succeeded', providerChargeId: `ch_fake_${++this.chargeSeq}` };
      case 'decline':
        return { outcome: 'declined', declineCode: next.code };
      case 'timeout':
        throw new ProviderTimeoutError();
    }
  }

  get calls(): readonly ChargeRequest[] {
    return this.recorded;
  }

  get callCount(): number {
    return this.recorded.length;
  }

  lastCall(): ChargeRequest {
    const last = this.recorded.at(-1);
    if (!last) throw new Error('payment provider was never called');
    return last;
  }

  clearCalls(): void {
    this.recorded.length = 0;
  }
}
