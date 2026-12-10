import { ChargeRequest, ChargeResult, PaymentProvider, ProviderTimeoutError, RefundRequest, RefundResult } from '../../src/paymentProvider';

type Outcome = { kind: 'succeed' } | { kind: 'decline' } | { kind: 'timeout' };

/** Test double for the external provider: scripted outcomes + a recorded call log. */
export class MockPaymentProvider implements PaymentProvider {
  readonly calls: ChargeRequest[] = [];
  readonly refunds: RefundRequest[] = [];
  private refundFailures = 0;
  delayMs = 0;
  private queue: Outcome[] = [];
  private fallback: Outcome = { kind: 'succeed' };
  private refSeq = 0;

  willSucceed(times = 1) { return this.enqueue({ kind: 'succeed' }, times); }
  willDecline(times = 1) { return this.enqueue({ kind: 'decline' }, times); }
  willTimeout(times = 1) { return this.enqueue({ kind: 'timeout' }, times); }
  /** Outcome used once the scripted queue is empty. */
  defaultsTo(kind: Outcome['kind']) { this.fallback = { kind }; return this; }

  /** The next `times` refund calls time out (provider unreachable). */
  willFailRefund(times = 1) { this.refundFailures += times; return this; }

  get callCount() { return this.calls.length; }
  get lastCall() { return this.calls.at(-1); }
  reset() { this.calls.length = 0; this.refunds.length = 0; this.queue = []; this.refundFailures = 0; }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    this.calls.push({ ...request });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const outcome = this.queue.shift() ?? this.fallback;
    if (outcome.kind === 'timeout') throw new ProviderTimeoutError();
    return { status: outcome.kind === 'succeed' ? 'succeeded' : 'declined', providerRef: `ch_${++this.refSeq}` };
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    this.refunds.push({ ...request });
    if (this.refundFailures > 0) { this.refundFailures--; throw new ProviderTimeoutError(); }
    return { status: 'refunded', providerRef: `re_${this.refunds.length}` };
  }

  private enqueue(o: Outcome, times: number) {
    for (let i = 0; i < times; i++) this.queue.push(o);
    return this;
  }
}
