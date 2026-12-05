import { vi, type Mock } from 'vitest';
import {
  ProviderTimeoutError,
  type ChargeRequest,
  type ChargeResult,
  type Clock,
  type Notifier,
  type PaymentProvider,
} from '../../src/ports';

type Outcome = { kind: 'succeed' } | { kind: 'decline'; reason: string } | { kind: 'timeout' };

/**
 * Test double for the external payment provider.
 * Configurable outcomes (success / decline / timeout, single or sequence) and
 * recorded calls so tests assert on arguments, not just "was called".
 */
export class MockPaymentProvider implements PaymentProvider {
  private queue: Outcome[] = [];
  private fallback: Outcome = { kind: 'succeed' };
  private refCounter = 0;
  readonly chargeSpy: Mock<(request: ChargeRequest) => Promise<ChargeResult>>;

  constructor() {
    this.chargeSpy = vi.fn((request: ChargeRequest) => this.handle(request));
  }

  charge(request: ChargeRequest): Promise<ChargeResult> {
    return this.chargeSpy(request);
  }

  alwaysSucceed(): this {
    this.fallback = { kind: 'succeed' };
    return this;
  }
  alwaysDecline(reason = 'card_declined'): this {
    this.fallback = { kind: 'decline', reason };
    return this;
  }
  alwaysTimeout(): this {
    this.fallback = { kind: 'timeout' };
    return this;
  }
  /** Outcomes consumed in order; falls back to the default afterwards. */
  sequence(...outcomes: Outcome[]): this {
    this.queue = [...outcomes];
    return this;
  }

  get calls(): ChargeRequest[] {
    return this.chargeSpy.mock.calls.map(([req]) => req);
  }
  callCount(): number {
    return this.chargeSpy.mock.calls.length;
  }
  lastCall(): ChargeRequest | undefined {
    return this.calls.at(-1);
  }
  /** Forget recorded calls but keep configured outcomes (use after test setup). */
  clearCalls(): void {
    this.chargeSpy.mockClear();
  }
  reset(): void {
    this.chargeSpy.mockClear();
    this.queue = [];
    this.fallback = { kind: 'succeed' };
  }

  private async handle(_request: ChargeRequest): Promise<ChargeResult> {
    const outcome = this.queue.shift() ?? this.fallback;
    switch (outcome.kind) {
      case 'succeed':
        return { status: 'succeeded', providerRef: `ch_mock_${++this.refCounter}` };
      case 'decline':
        return { status: 'declined', reason: outcome.reason };
      case 'timeout':
        throw new ProviderTimeoutError();
    }
  }
}

/** Deterministic clock: tests advance time explicitly instead of sleeping. */
export class FakeClock implements Clock {
  constructor(private current: Date = new Date('2026-01-01T00:00:00.000Z')) {}

  now(): Date {
    return new Date(this.current);
  }

  advanceDays(days: number): void {
    this.current = new Date(this.current.getTime() + days * 86_400_000);
  }
}

/** Records notifications so tests can prove duplicate webhooks fire side effects once. */
export class SpyNotifier implements Notifier {
  readonly notifySpy = vi.fn<Notifier['notify']>();

  notify(event: { subscriptionId: string; kind: string }): void {
    this.notifySpy(event);
  }

  get count(): number {
    return this.notifySpy.mock.calls.length;
  }
}
