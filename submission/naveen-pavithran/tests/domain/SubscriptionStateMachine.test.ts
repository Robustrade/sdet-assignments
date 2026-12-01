
import { SubscriptionStateMachine } from '../../src/domain/SubscriptionStateMachine';

describe('Subscription State Machine', () => {

    const stateMachine = new SubscriptionStateMachine();

    describe('Valid transitions', () => {

        it.each([
            {
                from: 'trialing',
                event: 'payment.succeeded',
                to: 'active'
            },
            {
                from: 'trialing',
                event: 'payment.failed',
                to: 'past_due'
            },
            {
                from: 'active',
                event: 'payment.failed',
                to: 'past_due'
            },
            {
                from: 'past_due',
                event: 'payment.succeeded',
                to: 'active'
            },
            {
                from: 'past_due',
                event: 'retries.exhausted',
                to: 'canceled'
            },
            {
                from: 'active',
                event: 'customer.canceled',
                to: 'canceled'
            },
            {
                from: 'trialing',
                event: 'customer.canceled',
                to: 'canceled'
            }
        ] as const)(
            '$from + $event should transition to $to',
            ({ from, event, to }) => {
                expect(
                    stateMachine.transition(from, event)
                ).toBe(to);
            }
        );
    });

    describe('Invalid transitions', () => {

        it.each([
            {
                from: 'canceled',
                event: 'payment.succeeded'
            },
            {
                from: 'active',
                event: 'retries.exhausted'
            },
            {
                from: 'trialing',
                event: 'retries.exhausted'
            }
        ] as const)(
            'should reject $from + $event',
            ({ from, event }) => {
                expect(() =>
                    stateMachine.transition(from, event)
                ).toThrow('Invalid subscription transition');
            }
        );
    });
});
