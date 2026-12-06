/**
 * PATTERN: explicit State-machine transition table.
 * The ONLY place a subscription status is derived. Services call `next()` and
 * persist the result, so illegal transitions are structurally unreachable.
 */
export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Business triggers that may move a subscription. API calls and webhooks map onto these. */
export const TRIGGERS = [
  'TRIAL_CHARGE_SUCCEEDED',
  'TRIAL_CHARGE_FAILED',
  'RECURRING_CHARGE_FAILED',
  'RETRY_SUCCEEDED',
  'RETRIES_EXHAUSTED',
  'CANCEL',
] as const;
export type Trigger = (typeof TRIGGERS)[number];

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: SubscriptionStatus,
    public readonly trigger: Trigger,
  ) {
    super(`Invalid transition: ${from} --(${trigger})--> ?`);
    this.name = 'InvalidTransitionError';
  }
}

const TRANSITIONS: Readonly<Record<SubscriptionStatus, Readonly<Partial<Record<Trigger, SubscriptionStatus>>>>> = {
  trialing: { TRIAL_CHARGE_SUCCEEDED: 'active', TRIAL_CHARGE_FAILED: 'past_due', CANCEL: 'canceled' },
  active: { RECURRING_CHARGE_FAILED: 'past_due', CANCEL: 'canceled' },
  past_due: { RETRY_SUCCEEDED: 'active', RETRIES_EXHAUSTED: 'canceled' },
  canceled: {}, // terminal
};

export class SubscriptionStateMachine {
  static canTransition(from: SubscriptionStatus, trigger: Trigger): boolean {
    return TRANSITIONS[from][trigger] !== undefined;
  }

  static next(from: SubscriptionStatus, trigger: Trigger): SubscriptionStatus {
    const to = TRANSITIONS[from][trigger];
    if (!to) throw new InvalidTransitionError(from, trigger);
    return to;
  }

  /** Exposed so tests can enumerate the table and prove every edge is exercised. */
  static validTransitions(): Array<{ from: SubscriptionStatus; trigger: Trigger; to: SubscriptionStatus }> {
    return (Object.keys(TRANSITIONS) as SubscriptionStatus[]).flatMap((from) =>
      (Object.entries(TRANSITIONS[from]) as Array<[Trigger, SubscriptionStatus]>).map(([trigger, to]) => ({
        from,
        trigger,
        to,
      })),
    );
  }
}
