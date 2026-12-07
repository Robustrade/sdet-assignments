/**
 * Test seam for partial-failure scenarios. Production wiring uses NO_FAULTS; tests inject a
 * scripted implementation that throws at a named point inside a DB transaction, proving the
 * transaction rolls back cleanly. This is explicitly a test double, not business logic.
 */
export type FaultPoint =
  | 'subscription.create' // after the subscription row is inserted, before commit
  | 'billing.settle' //       after the provider returned, while recording the outcome
  | 'webhook.apply'; //       after the event is accepted, while applying its effects

export interface FaultInjector {
  check(point: FaultPoint): void;
}

export const NO_FAULTS: FaultInjector = { check: () => undefined };

export class InjectedFault extends Error {
  constructor(readonly point: FaultPoint) {
    super(`Injected fault at ${point}`);
    this.name = 'InjectedFault';
  }
}
