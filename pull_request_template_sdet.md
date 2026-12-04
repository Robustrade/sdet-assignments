# Subscription & Billing Service — SDET Assignment

## Summary

This project implements an automated validation suite for a Subscription & Billing Service using a minimal TypeScript and Node.js service fixture.

The suite validates subscription API behavior, lifecycle transitions, persistence, webhook processing, and interactions with an external payment provider through a mock.

The implementation focuses on verifying business behavior and important billing invariants without integrating with a real payment gateway or production database.

The service supports subscription creation, retrieval, cancellation, payment processing simulation, and webhook-driven lifecycle updates.

## Test Strategy

### Levels covered

- API-level validation
- State-machine and lifecycle validation
- Persistence validation
- External-integration validation using a mock payment provider
- Webhook signature, idempotency, and ordering validation

### In scope

- Creating and retrieving subscriptions
- Subscription cancellation
- Valid and invalid lifecycle transitions
- Payment success and failure scenarios
- Retry handling and retry exhaustion
- Invoice and payment state validation
- Webhook signature validation
- Malformed webhook request handling
- Duplicate webhook event handling
- Stale and out-of-order webhook handling
- Audit log validation
- Payment provider interaction validation

### Out of scope

- Real payment gateway integration
- Production database integration
- Actual webhook delivery from an external provider
- Live payment processing
- Production deployment and infrastructure
- Full end-to-end testing against a third-party payment platform

### What is real vs. stubbed/mocked, and why

The subscription service logic, API routes, state machine, repository behavior, and test assertions are implemented in the project.

The payment provider is represented by a mock implementation. This allows tests to control payment outcomes and verify provider calls without making real financial transactions.

Persistence is implemented using an in-memory repository. This keeps the fixture lightweight and allows tests to inspect stored subscriptions, invoices, webhook events, and audit entries.

Webhook delivery is simulated by sending webhook requests directly to the service.

These choices make the suite deterministic, fast, and suitable for validating business logic independently of external infrastructure.

## OOP & Design Pattern Choices

### State Machine

**Location:** `src/domain/SubscriptionStateMachine.ts`

The state machine defines valid subscription lifecycle transitions and rejects invalid transitions.

It helps ensure that subscription status changes follow the expected business rules rather than allowing arbitrary status updates.

### Builder Pattern

**Locations:**
- `src/builders/SubscriptionBuilder.ts`
- `src/builders/WebhookBuilder.ts`

Builders provide a convenient way to construct subscriptions and webhook payloads for tests.

They reduce repetitive setup and allow individual test scenarios to override only the fields relevant to that scenario.

### Repository Pattern

**Location:** `src/repositories/InMemoryBillingRepository.ts`

The repository provides a central interface for storing and retrieving subscriptions, invoices, webhook events, and audit entries.

It separates persistence operations from service business logic and allows tests to inspect stored state.

### Dependency Injection / Provider Abstraction

**Locations:**
- `src/providers/PaymentProvider.ts`
- `src/providers/MockPaymentProvider.ts`
- `src/services/SubscriptionService.ts`

The payment provider is accessed through an interface rather than being tightly coupled to a concrete payment implementation.

The mock provider is injected into the subscription service, allowing tests to control payment outcomes and verify provider interactions.

### Payment Provider Seam

The payment provider interface acts as the integration seam.

The service depends on the provider abstraction, while tests use the mock implementation. This makes it possible to test payment-related behavior without calling an external payment service.

## API Validation Approach

API tests exercise the service through HTTP requests and validate response status codes and response data.

The API suite covers subscription creation, retrieval, cancellation, and invalid request scenarios.

Webhook request validation is tested separately from webhook business logic.

### Webhook request validation

The webhook signature utility validates the HMAC signature against the raw request body.

The webhook API tests cover:
- Valid webhook requests
- Invalid signatures
- Malformed webhook payloads
- Rejection of invalid requests before business processing

Separating signature and request validation from business logic helps identify whether a failure originates from request handling or subscription processing.

### Failure scenarios covered

- Invalid subscription requests
- Invalid lifecycle transitions
- Payment failures
- Webhook signature failures
- Malformed webhook payloads
- Duplicate webhook events
- Stale webhook events
- Invalid invoice or subscription references
- Invalid payment amount or currency
- Attempts to change an already-paid invoice through a failed payment event
- Attempts to reactivate a canceled subscription

## Database Validation Approach

The fixture uses an in-memory repository to validate persisted state.

### Entities checked

- Subscriptions
- Invoices
- Webhook events
- Audit entries

### Invariants asserted

- Subscription status reflects the processed lifecycle event.
- Invoice status reflects the payment outcome.
- A paid invoice is not reverted by a later failed payment event.
- A refunded invoice is not marked paid again by a later payment-success event.
- Duplicate webhook event IDs are not processed more than once.
- Canceled subscriptions cannot be reactivated through webhook processing.
- Invalid or unrelated invoice references do not update subscription state.
- Audit entries reflect the relevant business operations.

### Persisted state across lifecycle stages

Tests inspect repository state after lifecycle operations and webhook processing, not only after subscription creation.

The suite validates changes to subscription status, invoice status, webhook event records, and audit entries after successful payments, failed payments, retries, cancellation, and webhook processing.

## Mock Payment Provider & Webhook Validation

### Payment provider mock

The mock payment provider implements the payment provider interface.

It allows tests to simulate successful and failed payment attempts without making real payment requests.

Tests verify provider interactions, including whether the provider was called and whether the expected payment information was passed.

### Webhook idempotency

Webhook idempotency is validated using the `event_id` field.

When the same event is received more than once, the service identifies it as a duplicate and avoids processing the business operation again.

Tests verify that duplicate delivery does not cause repeated payment state changes or duplicate business processing.

### Out-of-order and stale webhook delivery

Webhook ordering is tested using provider event timestamps.

A webhook with an older provider timestamp than a previously processed payment webhook is treated as stale and ignored.

The test verifies that the stale event does not change the subscription or invoice state and does not create additional business audit activity.

## State-Machine / Lifecycle Coverage

The lifecycle tests cover the following valid transitions:

| From | To | Trigger |
|---|---|---|
| Trialing | Active | Successful payment |
| Trialing | Past due | Failed payment |
| Active | Past due | Failed payment |
| Past due | Active | Successful retry |
| Past due | Canceled | Retry exhaustion |
| Trialing | Canceled | Cancellation |
| Active | Canceled | Cancellation |

The tests also verify that invalid transitions are rejected, including attempts to reactivate a canceled subscription and other transitions not permitted by the state machine.

The state-machine tests provide confidence that lifecycle behavior follows the defined transition rules and that invalid state changes are prevented by the service logic.

## Test Architecture

The test suite is organized by validation responsibility:

| Test file | Purpose |
|---|---|
| `tests/api/app.test.ts` | API endpoint behavior |
| `tests/webhooks/webhookSignature.test.ts` | HMAC signature validation |
| `tests/webhooks/webhookApi.test.ts` | Webhook request and API handling |
| `tests/lifecycle/subscriptionLifecycle.test.ts` | Subscription lifecycle transitions |
| `tests/persistence/billingPersistence.test.ts` | Repository and persisted state validation |
| `tests/webhooks/webhookOrdering.test.ts` | Duplicate, ordering, and stale webhook behavior |

The architecture uses builders to create test data, a mock provider to control payment outcomes, and an in-memory repository to inspect persisted state.

This structure keeps tests focused and makes it easier to add new scenarios without duplicating setup logic.

## Validation

The following command was executed:

```bash
npm.cmd test
```

Result:

- Test files passed: 6
- Tests passed: 36
- Tests failed: 0

The test suite was executed using Vitest.

Additional linting, build/type-checking, schema validation, and clean-install validation should be run before final submission if those scripts are configured in the project.

## Known Limitations / Next Steps



- Persistence uses an in-memory repository rather than a real database.
- Payment processing is simulated through a mock provider.
- Webhook delivery is simulated rather than performed by an external payment provider.
- Plan-change API behavior is not currently confirmed as implemented and should be added or verified against the assignment requirement.
- Provider event ordering currently uses provider timestamps as the ordering signal. A production implementation may require provider-specific event sequencing or more granular ordering rules.
- Additional validation could include running the suite against a real database adapter and a provider sandbox.

## Responsible AI Usage

AI tools were used as an assistant during development to help review requirements, identify test scenarios, troubleshoot implementation issues, and refine parts of the test fixture.

The implementation and test results were reviewed through local execution.

The developer verified the test suite using Vitest and corrected implementation issues identified during testing, including webhook timestamp ordering and a TypeScript import syntax error.

AI assistance was used to support development and review; the final code and test execution were checked locally.

## Author Checklist

- [ ] Linting passes
- [ ] Type check passes (`npm run build` or `tsc --noEmit`)
- [x] Test suite passes
- [ ] Schema/setup validation passes
- [x] Lifecycle transitions are exercised by tests
- [x] At least two invalid transitions are covered
- [x] Webhook idempotency using duplicate `event_id` is tested
- [ ] README was tested from a clean setup