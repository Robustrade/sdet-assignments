export const ALL_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof ALL_STATUSES)[number];
/** `null` = the subscription does not exist yet (the "(new)" row in STRATEGY.md 4.2). */
export type FromStatus = SubscriptionStatus | null;

export interface Transition {
  from: FromStatus;
  to: SubscriptionStatus;
  trigger: string;
}

/** Single source of truth: STRATEGY.md section 4.2. Anything not listed is illegal. */
export const TRANSITIONS: readonly Transition[] = [
  { from: null, to: 'trialing', trigger: 'create, plan with a trial' },
  { from: null, to: 'active', trigger: 'create, no trial, charge succeeded' },
  { from: null, to: 'past_due', trigger: 'create, no trial, charge declined or timed out' },
  { from: 'trialing', to: 'active', trigger: 'trial-end charge succeeded, or payment.succeeded' },
  { from: 'trialing', to: 'past_due', trigger: 'trial-end charge declined or timed out, or payment.failed' },
  { from: 'trialing', to: 'canceled', trigger: 'cancel' },
  { from: 'active', to: 'past_due', trigger: 'payment.failed (non-stale, unpaid invoice)' },
  { from: 'active', to: 'canceled', trigger: 'cancel' },
  { from: 'past_due', to: 'active', trigger: 'payment.succeeded' },
  { from: 'past_due', to: 'canceled', trigger: 'cancel' },
];

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: FromStatus,
    readonly to: SubscriptionStatus,
  ) {
    super(`Illegal subscription transition: ${from ?? '(new)'} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: FromStatus, to: SubscriptionStatus): boolean {
  return TRANSITIONS.some((t) => t.from === from && t.to === to);
}

/** Returns `to` if the move is in the table, otherwise throws IllegalTransitionError. */
export function transition(from: FromStatus, to: SubscriptionStatus): SubscriptionStatus {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
  return to;
}
