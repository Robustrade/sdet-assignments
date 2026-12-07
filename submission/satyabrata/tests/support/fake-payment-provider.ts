import { vi } from 'vitest';
import {
  ProviderTimeoutError,
  type ChargeRequest,
  type ChargeResult,
  type PaymentProvider,
} from '../../src/billing/payment-provider';

/**
 * Test double for the external payment provider.
 *
 * - Scriptable: queue outcomes (`respondWith('decline', 'succeed')`) or set a default.
 * - Recording: `charge` is a vi.fn(), so call count / arguments / order are all assertable.
 * - Realistic about money: like real providers it dedupes on idempotency key, and it tracks
 *   which charges actually captured money — including "timed out but charged", the nastiest
 *   partial failure — so tests can prove a customer was charged exactly once.
 */
export type ScriptedOutcome = 'succeed' | 'decline' | 'timeout' | 'timeout_but_charged';

export class FakePaymentProvider implements PaymentProvider {
  private readonly queue: ScriptedOutcome[] = [];
  private fallback: ScriptedOutcome = 'succeed';
  private chargeSeq = 0;
  /** idempotencyKey → chargeId for every charge that actually captured money. */
  private readonly captured = new Map<string, { chargeId: string; request: ChargeRequest }>();

  private interleave?: () => Promise<unknown>;

  readonly charge = vi.fn(async (request: ChargeRequest): Promise<ChargeResult> => {
    const hook = this.interleave;
    this.interleave = undefined;
    if (hook) await hook(); // something else happens while this charge is "on the wire"
    return this.respond(request);
  });

  /** Runs `action` while the next charge is in flight — deterministic race reproduction. */
  whileNextChargeInFlight(action: () => Promise<unknown>): this {
    this.interleave = action;
    return this;
  }

  /** Next calls consume these outcomes in order; afterwards the default applies. */
  respondWith(...outcomes: ScriptedOutcome[]): this {
    this.queue.push(...outcomes);
    return this;
  }

  byDefault(outcome: ScriptedOutcome): this {
    this.fallback = outcome;
    return this;
  }

  get calls(): ChargeRequest[] {
    return this.charge.mock.calls.map(([request]) => request);
  }

  callsFor(subscriptionId: string): ChargeRequest[] {
    return this.calls.filter((c) => c.subscriptionId === subscriptionId);
  }

  /** Charges that moved money, one per idempotency key. */
  get capturedCharges(): { chargeId: string; request: ChargeRequest }[] {
    return [...this.captured.values()];
  }

  chargeIdFor(idempotencyKey: string): string | undefined {
    return this.captured.get(idempotencyKey)?.chargeId;
  }

  private respond(request: ChargeRequest): ChargeResult {
    const previous = this.captured.get(request.idempotencyKey);
    if (previous) return { status: 'succeeded', chargeId: previous.chargeId }; // provider-side dedupe

    const outcome = this.queue.shift() ?? this.fallback;
    switch (outcome) {
      case 'succeed':
        return { status: 'succeeded', chargeId: this.capture(request) };
      case 'decline':
        return { status: 'declined', declineCode: 'card_declined' };
      case 'timeout':
        throw new ProviderTimeoutError();
      case 'timeout_but_charged':
        this.capture(request);
        throw new ProviderTimeoutError();
    }
  }

  private capture(request: ChargeRequest): string {
    const chargeId = `ch_${String(++this.chargeSeq).padStart(3, '0')}`;
    this.captured.set(request.idempotencyKey, { chargeId, request });
    return chargeId;
  }
}
