import {
    SubscriptionStatus,
    SubscriptionEvent
} from './Subscription';

export class SubscriptionStateMachine {

    private transitions: Record<
        SubscriptionStatus,
        Partial<Record<SubscriptionEvent, SubscriptionStatus>>
    > = {
            trialing: {
                'payment.succeeded': 'active',
                'payment.failed': 'past_due',
                'customer.canceled': 'canceled'
            },

            active: {
                'payment.failed': 'past_due',
                'customer.canceled': 'canceled'
            },

            past_due: {
                'payment.succeeded': 'active',
                'retries.exhausted': 'canceled'
            },

            canceled: {}
        };

    transition(
        from: SubscriptionStatus,
        event: SubscriptionEvent
    ): SubscriptionStatus {

        const nextStatus = this.transitions[from][event];

        if (!nextStatus) {
            throw new Error('Invalid subscription transition');
        }

        return nextStatus;
    }
}
