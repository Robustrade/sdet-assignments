# Reviewer Guide

## What this project demonstrates

This repository contains a small subscription-and-billing service fixture plus an automated test suite. The service is deliberately self-contained so the tests can run without real payment credentials or external infrastructure.

## Main request flow

1. A client sends `POST /subscriptions`.
2. The HTTP layer forwards the request to `SubscriptionService.create()`.
3. The service validates the customer, payment method and plan.
4. A subscription is persisted with an initial `trialing` state.
5. If the selected plan requires an immediate charge, the payment-provider adapter is called.
6. A successful or failed charge updates the subscription state and creates an invoice.
7. Provider webhooks are signature-verified at the HTTP boundary before the application service processes them.
8. State changes are validated by `SubscriptionStateMachine` and written to the audit history.

## Why the code is separated this way

- **Domain** contains business types, errors, builders and lifecycle rules.
- **Application** coordinates the use cases without knowing about HTTP details.
- **Infrastructure** provides replaceable persistence, payment and signature adapters.
- **HTTP** translates requests and responses at the API boundary.
- **Testkit** creates a repeatable fixture for isolated tests.
- **Tests** verify externally visible behavior and important persistence side effects.

## Test coverage at a glance

- Subscription creation, retrieval and cancellation.
- Invalid request handling and prevention of unintended persistence/provider calls.
- Allowed and disallowed subscription status transitions.
- Successful, declined and timed-out provider outcomes.
- Webhook signature validation and malformed payload rejection.
- Payment success/failure/refund lifecycle handling.
- Duplicate webhook delivery and late/stale event handling.
- Invoice, webhook-event and audit persistence assertions.

## Important scope note

The repository uses in-memory storage and a mock payment provider. It is an executable assignment fixture, not a production-ready billing system. Durable storage, database transactions, concurrent webhook claiming, authentication/authorization, retry scheduling, tax and proration are outside the current scope.
