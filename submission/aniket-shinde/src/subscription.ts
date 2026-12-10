import type { PlanName } from './plans';

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type Trigger = 'PAYMENT_SUCCEEDED' | 'PAYMENT_FAILED' | 'RETRIES_EXHAUSTED' | 'CANCEL';

type TransitionTable = Readonly<Record<SubscriptionStatus, Readonly<Partial<Record<Trigger, SubscriptionStatus>>>>>;

/**
 * The ONLY place lifecycle rules live. Anything not in this table is illegal.
 * `canceled` has no outgoing edges, so it is terminal by construction.
 */
export const TRANSITIONS: TransitionTable = {
  trialing: { PAYMENT_SUCCEEDED: 'active', PAYMENT_FAILED: 'past_due', CANCEL: 'canceled' },
  active: { PAYMENT_SUCCEEDED: 'active', PAYMENT_FAILED: 'past_due', CANCEL: 'canceled' },
  past_due: { PAYMENT_SUCCEEDED: 'active', PAYMENT_FAILED: 'past_due', RETRIES_EXHAUSTED: 'canceled' },
  canceled: {},
};

export class InvalidTransitionError extends Error {
  constructor(readonly from: SubscriptionStatus, readonly trigger: Trigger) {
    super(`Invalid transition: ${trigger} is not allowed from ${from}`);
  }
}

export class SubscriptionStateMachine {
  static canApply(from: SubscriptionStatus, trigger: Trigger): boolean {
    return TRANSITIONS[from][trigger] !== undefined;
  }
  static next(from: SubscriptionStatus, trigger: Trigger): SubscriptionStatus {
    const to = TRANSITIONS[from][trigger];
    if (!to) throw new InvalidTransitionError(from, trigger);
    return to;
  }
}

/** Status is private: the only way to change it is apply(trigger). */
export class Subscription {
  private _status: SubscriptionStatus = 'trialing';
  failedRetries = 0;

  constructor(
    readonly id: string,
    readonly customerId: string,
    readonly plan: PlanName,
    readonly paymentMethodId: string,
    readonly createdAt: Date,
    readonly trialEndsAt: Date | null,
  ) {}

  get status(): SubscriptionStatus {
    return this._status;
  }

  /** Memento: used ONLY by Store.transaction to roll back a failed unit of work. Never for business transitions. */
  snapshot(): { status: SubscriptionStatus; failedRetries: number } {
    return { status: this._status, failedRetries: this.failedRetries };
  }
  restore(s: { status: SubscriptionStatus; failedRetries: number }): void {
    this._status = s.status;
    this.failedRetries = s.failedRetries;
  }

  apply(trigger: Trigger): { from: SubscriptionStatus; to: SubscriptionStatus } {
    const from = this._status;
    const to = SubscriptionStateMachine.next(from, trigger);
    this._status = to;
    return { from, to };
  }
}
