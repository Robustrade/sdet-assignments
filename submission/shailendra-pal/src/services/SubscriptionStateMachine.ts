import {
    SubscriptionStatus,
    SubscriptionEvent
} from '../models/types';

export class SubscriptionStateMachine {

    private readonly transitions: Record<
        SubscriptionStatus,
        Partial<Record<SubscriptionEvent, SubscriptionStatus>>
    > = {

            [SubscriptionStatus.TRIALING]: {

                [SubscriptionEvent.PAYMENT_SUCCEEDED]:
                    SubscriptionStatus.ACTIVE,

                [SubscriptionEvent.PAYMENT_FAILED]:
                    SubscriptionStatus.PAST_DUE,

                [SubscriptionEvent.CANCEL]:
                    SubscriptionStatus.CANCELED
            },

            [SubscriptionStatus.ACTIVE]: {

                [SubscriptionEvent.PAYMENT_FAILED]:
                    SubscriptionStatus.PAST_DUE,

                [SubscriptionEvent.CANCEL]:
                    SubscriptionStatus.CANCELED
            },

            [SubscriptionStatus.PAST_DUE]: {

                [SubscriptionEvent.PAYMENT_SUCCEEDED]:
                    SubscriptionStatus.ACTIVE,

                [SubscriptionEvent.RETRIES_EXHAUSTED]:
                    SubscriptionStatus.CANCELED
            },

            [SubscriptionStatus.CANCELED]: {}

        };

    public canTransition(
        currentStatus: SubscriptionStatus,
        event: SubscriptionEvent
    ): boolean {

        return this.transitions[currentStatus]?.[event]
            !== undefined;
    }

    public transition(
        currentStatus: SubscriptionStatus,
        event: SubscriptionEvent
    ): SubscriptionStatus {

        const nextStatus =
            this.transitions[currentStatus]?.[event];

        if (nextStatus === undefined) {

            throw new Error(
                `Invalid state transition: ${currentStatus} -> ${event}`
            );
        }

        return nextStatus;
    }

}
