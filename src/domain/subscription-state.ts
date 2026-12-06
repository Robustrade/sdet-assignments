import { SubscriptionStatus } from './types';
import { DomainError } from './errors';
// A single transition table keeps lifecycle rules out of API handlers and services.
const transitions: Record<SubscriptionStatus, SubscriptionStatus[]> = {
    trialing: ['active', 'past_due', 'canceled'],
    active: ['past_due', 'canceled'],
    past_due: ['active', 'canceled'],
    canceled: []
};
export class SubscriptionStateMachine {
    canTransition(from: SubscriptionStatus, to: SubscriptionStatus): boolean { return transitions[from].includes(to); }
    transition(from: SubscriptionStatus, to: SubscriptionStatus): SubscriptionStatus {
        if (!this.canTransition(from, to))
            throw new DomainError(`Invalid subscription transition: ${from} -> ${to}`, 409);
        return to;
    }
}
