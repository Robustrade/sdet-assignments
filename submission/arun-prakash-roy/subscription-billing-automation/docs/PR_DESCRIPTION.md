# PR: Add subscription billing integration test framework

## Test strategy

This submission uses the assignment's Option 2 because no existing service,
API contract or environment was supplied. It builds a minimal Express service
fixture and validates it through HTTP using Supertest and Vitest.

Coverage includes API validation, lifecycle transitions, webhook signatures,
idempotency, event ordering, SQLite persistence, payment provider outcomes and
an end-to-end trial-to-active workflow.

## Scope and test doubles

- Real: Express routes, subscription service, SQLite persistence and HMAC
  signature verification.
- Mocked: external payment provider, injected through the `PaymentProvider`
  interface and implemented with Vitest `vi.fn()`.
- Simulated: provider webhook delivery, sent as HTTP requests with signed raw
  JSON payloads.

No real payment network calls or financial transactions are performed.

## OOP and design patterns

- State: explicit subscription transition table in `SubscriptionState`.
- Builder: fluent builders for customers, subscription requests and webhooks.
- Repository: dedicated persistence access classes for customers,
  subscriptions, invoices, webhook events and audit records.
- Factory: `createTestContext` creates isolated application dependencies.
- Adapter / Strategy: `PaymentProvider` interface separates billing logic from
  the external payment dependency.

## API and persistence validation

Typed API clients encapsulate endpoint paths and Supertest requests. Tests
assert HTTP status and response payloads, then independently query SQLite
through repositories. Persisted subscription state, invoice state, webhook
records, duplicate delivery attempts and audit history are checked.

## Webhook and provider validation

The webhook simulator signs the exact raw JSON body using HMAC-SHA256. Tests
cover invalid signatures, malformed payloads, amount mismatches, duplicate
event IDs, success followed by failure for the same invoice, and delivery after
cancellation. Provider tests assert invocation count and request arguments for
success, decline and timeout outcomes.

## Limitations and tradeoffs

This is a deliberately small fixture, not a production billing service. Retry
exhaustion is represented by a service operation because the assignment does
not define an external retry-exhaustion contract. Refund behavior is an explicit
fixture assumption. Plan changes, proration, concurrency and production
provider integration are not implemented.

## Responsible AI usage

AI assistance was used to help structure the initial architecture, generate
boilerplate and review test coverage. The candidate must personally review the
implementation, run the test and quality commands, validate all assumptions,
and correct any issues before submitting the PR. Do not claim checks passed
unless they have been run successfully in the target environment.
