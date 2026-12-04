import {
    SubscriptionStatus as Status,
    SubscriptionEvent as Event
} from '../../src/models/types';

import {
    SubscriptionStateMachine
} from '../../src/services/SubscriptionStateMachine';

describe('Subscription State Machine', () => {

    let stateMachine: SubscriptionStateMachine;

    beforeEach(() => {
        stateMachine = new SubscriptionStateMachine();
    });

    describe('Valid State Transitions', () => {

        test.each([
            [
                Status.TRIALING,
                Event.PAYMENT_SUCCEEDED,
                Status.ACTIVE
            ],
            [
                Status.TRIALING,
                Event.PAYMENT_FAILED,
                Status.PAST_DUE
            ],
            [
                Status.ACTIVE,
                Event.PAYMENT_FAILED,
                Status.PAST_DUE
            ],
            [
                Status.PAST_DUE,
                Event.PAYMENT_SUCCEEDED,
                Status.ACTIVE
            ],
            [
                Status.PAST_DUE,
                Event.RETRIES_EXHAUSTED,
                Status.CANCELED
            ],
            [
                Status.ACTIVE,
                Event.CANCEL,
                Status.CANCELED
            ],
            [
                Status.TRIALING,
                Event.CANCEL,
                Status.CANCELED
            ]
        ])(
            'should transition from %s on %s to %s',
            (currentStatus, event, expectedStatus) => {

                const actualStatus = stateMachine.transition(
                    currentStatus,
                    event
                );

                expect(actualStatus).toBe(expectedStatus);
            }
        );

    });

    describe('Invalid State Transitions', () => {

        test.each([
            [Status.CANCELED, Event.PAYMENT_SUCCEEDED],
            [Status.CANCELED, Event.PAYMENT_FAILED],
            [Status.CANCELED, Event.CANCEL],
            [Status.CANCELED, Event.RETRIES_EXHAUSTED],
            [Status.TRIALING, Event.RETRIES_EXHAUSTED],
            [Status.ACTIVE, Event.RETRIES_EXHAUSTED]
        ])(
            'should reject transition from %s on %s',
            (currentStatus, event) => {

                expect(() => {
                    stateMachine.transition(
                        currentStatus,
                        event
                    );
                }).toThrow('Invalid state transition');
            }
        );

    });

    describe('Transition Validation', () => {

        test('should identify an allowed transition', () => {

            expect(
                stateMachine.canTransition(
                    Status.TRIALING,
                    Event.PAYMENT_SUCCEEDED
                )
            ).toBe(true);

        });

        test('should identify a prohibited transition', () => {

            expect(
                stateMachine.canTransition(
                    Status.CANCELED,
                    Event.PAYMENT_SUCCEEDED
                )
            ).toBe(false);

        });

    });

});
