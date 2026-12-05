# Requirement Traceability Matrix

## Objective

This document maps the Subscription and Billing Service requirements to the automated test suites. It provides visibility into functional coverage, lifecycle transitions, financial integrity, webhook reliability and failure recovery.

## Requirement Coverage

| ID | Requirement | Automated Test Suite | Coverage |
|---|---|---|---|
| REQ-01 | Create subscription with trial | subscriptions.spec.ts, subscriptionService.spec.ts | Automated |
| REQ-02 | Create subscription without trial | subscriptions.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-03 | Reject invalid subscription plan | subscriptions.spec.ts, planChange.spec.ts | Automated |
| REQ-04 | Reject unknown customer | customerValidation.spec.ts | Automated |
| REQ-05 | Validate payment method and ownership | customerValidation.spec.ts | Automated |
| REQ-06 | Retrieve existing and unknown subscriptions | subscriptions.spec.ts | Automated |
| REQ-07 | Trialing to active | stateMachine.spec.ts, billingService.spec.ts | Automated |
| REQ-08 | Trialing to past_due | stateMachine.spec.ts, billingService.spec.ts | Automated |
| REQ-09 | Active to past_due | stateMachine.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-10 | Past_due to active | stateMachine.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-11 | Past_due to canceled | stateMachine.spec.ts, billingService.spec.ts | Automated |
| REQ-12 | Active to canceled | stateMachine.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-13 | Trialing to canceled | stateMachine.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-14 | Prevent reactivation of canceled subscription | stateMachine.spec.ts, webhook.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-15 | Validate trial expiry and plan pricing | subscriptionLifecycle.spec.ts | Automated |
| REQ-16 | Upgrade and downgrade subscription | planChange.spec.ts | Automated |
| REQ-17 | Validate renewal pricing after plan change | planChange.spec.ts | Automated |
| REQ-18 | Prevent unwanted plan-change side effects | planChange.spec.ts | Automated |
| REQ-19 | Validate payment provider request arguments | paymentProvider.spec.ts, customerValidation.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-20 | Handle successful and failed payments | paymentProvider.spec.ts, billingService.spec.ts | Automated |
| REQ-21 | Recover from payment provider timeout | paymentProvider.spec.ts, billingService.spec.ts | Automated |
| REQ-22 | Prevent duplicate payment charges | billingService.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-23 | Verify webhook signatures | webhook.spec.ts | Automated |
| REQ-24 | Reject malformed webhook payloads | webhook.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-25 | Process successful and failed payment webhooks | webhook.spec.ts | Automated |
| REQ-26 | Handle duplicate webhook delivery | webhook.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-27 | Handle delayed and out-of-order events | webhook.spec.ts, businessInvariants.spec.ts | Automated within fixture rules |
| REQ-28 | Reconcile full refund notifications | webhook.spec.ts, subscriptionLifecycle.spec.ts | Automated within fixture rules |
| REQ-29 | Recover from partial database failure | billingService.spec.ts, webhook.spec.ts | Automated |
| REQ-30 | Verify API and database consistency | subscriptions.spec.ts, subscriptionLifecycle.spec.ts | Automated |
| REQ-31 | Validate database constraints and relationships | database.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-32 | Validate financial reconciliation | subscriptionLifecycle.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-33 | Prevent cross-customer financial modification | subscriptionLifecycle.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-34 | Validate lifecycle and financial invariants | businessInvariants.spec.ts | Automated |
| REQ-35 | Complete end-to-end subscription journey | subscriptionLifecycle.spec.ts, businessInvariants.spec.ts | Automated |
| REQ-36 | Verify webhook delivery audit | webhook.spec.ts, businessInvariants.spec.ts | Automated |

## Assumptions and Limitations

- The application under test is a lightweight local fixture using Express and SQLite.
- Payment provider behavior is simulated using a configurable test double.
- Basic and Pro pricing, trial duration and retry limits are defined fixture assumptions.
- Plan changes affect the next billing cycle without proration.
- Existing trial expiry is preserved during a plan change.
- Refund notifications reconcile the original payment record without initiating an external refund.
- A refunded subscription remains active under the selected fixture policy.
- Duplicate webhook event IDs are treated as previously processed deliveries.
- Conflicting payloads using an already processed event ID are not separately detected.
- Finalized payment attempts are treated as immutable.
- Subscription creation does not provide request-level idempotency.
- Distributed concurrency, production authentication and external payment gateway integration are outside the implemented fixture scope.

## Execution Status

To be updated after final regression execution.

- Expected test suites: 12
- Expected automated tests: 142
- Actual passed tests: Pending final execution
- Actual failed tests: Pending final execution
- Code coverage: Pending final coverage report

## Traceability Note

Requirement identifiers in this matrix are locally assigned for traceability. Coverage should be reviewed against the original assignment specification and TEST_SCENARIOS.md before final submission. Automated coverage does not independently establish production readiness.
