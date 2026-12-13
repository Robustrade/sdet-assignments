# Subscription & Billing Service — SDET Assignment

## 1. Project Overview

This project implements a lightweight, object-oriented automation solution for validating a Subscription & Billing Service.

The solution follows **Option 3 — Hybrid** from the assignment:

- A lightweight TypeScript-based service provides the core application behaviour.
- Subscription lifecycle rules are implemented through an explicit state machine.
- SQLite provides real persistence for subscriptions, invoices, payments and webhook events.
- The external payment provider is replaced by a configurable test double.
- Payment-provider webhooks are simulated through signed HTTP requests.

The primary objective is to validate business correctness across API, application, domain, persistence and external-integration boundaries rather than build a complete billing platform.

## 2. Technology Stack

| Technology | Purpose |
|---|---|
| TypeScript | Application and test implementation |
| Node.js | Runtime |
| Express | HTTP API |
| Vitest | Automated test execution |
| Supertest | HTTP endpoint testing |
| SQLite / better-sqlite3 | Persistence |
| FakePaymentProvider | Controlled external payment-provider behaviour |

## 3. Architecture

The project separates application responsibilities into the following layers:

```text
src/
├── api/
│   ├── app.ts
│   └── routes/
│       ├── subscriptions.ts
│       └── webhooks.ts
├── application/
│   ├── plan-catalog.ts
│   ├── subscription-service.ts
│   └── webhook-service.ts
├── domain/
│   └── models/
│       ├── invoice.ts
│       ├── payment.ts
│       ├── plan.ts
│       └── subscription.ts
├── infrastructure/
│   ├── database/
│   │   └── database.ts
│   └── repositories/
│       ├── sqlite-customer-repository.ts
│       └── sqlite-subscription-repository.ts
└── ports/
    ├── customer-repository.ts
    ├── payment-provider.ts
    └── subscription-repository.ts

tests/
├── api/
│   ├── subscriptions.test.ts
│   └── webhooks.test.ts
├── state-machine/
│   └── subscription-lifecycle.test.ts
└── support/
    ├── builders/
    │   └── subscription-request-builder.ts
    └── fakes/
        └── fake-payment-provider.ts
```

### Architectural responsibilities

- **API:** Handles HTTP requests, payload validation, signature verification and response mapping.
- **Application:** Coordinates subscription operations and webhook processing.
- **Domain:** Defines subscription lifecycle transitions, invoice state and payment models.
- **Ports:** Defines contracts for external dependencies and persistence.
- **Infrastructure:** Implements SQLite persistence and repository operations.
- **Tests:** Validate API contracts, lifecycle behaviour, persistence and provider interactions.

## 4. API Operations

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/subscriptions` | Create a subscription |
| GET | `/subscriptions/{id}` | Retrieve a subscription |
| POST | `/subscriptions/{id}/cancel` | Cancel a subscription |
| POST | `/webhooks/payment-provider` | Process an inbound payment-provider event |

Supported webhook event types:

- `payment.succeeded`
- `payment.failed`
- `payment.refunded`

Webhook requests require an HMAC-SHA256 signature supplied through the `X-Provider-Signature` header.

## 5. Testing Scope

The automation suite covers the five required testing categories:

1. **API Contract and Validation:** Subscription creation, retrieval, cancellation and webhook request validation.
2. **State-Machine and Workflow:** Valid lifecycle transitions, invalid transitions and terminal-state behaviour.
3. **Database Verification:** Subscription, invoice, payment and webhook-event persistence.
4. **Mock Provider and Webhook Interaction:** Provider outcomes, call arguments, duplicate delivery and event ordering.
5. **End-to-End Workflows:** API and webhook processing through application logic to persisted business outcomes.

### Current automated test coverage

| Test suite | Test cases |
|---|---:|
| Subscription lifecycle | 15 |
| Subscription API | 16 |
| Webhook API | 12 |
| **Total** | **43** |

The suite includes validation of payment success, failure and timeout; webhook idempotency; out-of-order events; recurring payment recovery; cancellation; and transactional rollback.

## 6. Design Patterns

The implementation uses:

- **State Machine:** Explicit subscription lifecycle transition table.
- **Builder:** Reusable subscription request construction for API tests.
- **Interface-Based Dependency Injection:** Isolates the payment-provider dependency.
- **Repository:** Separates persistence operations from application business logic.

These patterns are applied where they provide concrete value to lifecycle correctness, testability and separation of responsibilities.

## 7. Prerequisites

- Node.js with npm.
- A supported environment for `better-sqlite3` native module installation.

The project was validated using Node.js v24.13.1 and npm v11.8.0.

## 8. Setup and Execution

Clone or obtain the project and navigate to its root directory.

Install dependencies:

```bash
npm ci
```

Run the complete automated test suite:

```bash
npm test
```

Run the TypeScript typecheck:

```bash
npm run typecheck
```

Run tests in watch mode:

```bash
npm run test:watch
```

Generate test coverage:

```bash
npm run test:coverage
```

The API tests use isolated in-memory SQLite databases and do not require an external database server or real payment-provider credentials.

## 9. Assumptions and Limitations

- This is a lightweight test fixture, not a production billing platform.
- The external payment provider is simulated through `FakePaymentProvider`.
- Provider timeout is treated as an unsuccessful payment attempt in the current fixture.
- Webhook currency validation currently supports USD.
- Retry-exhaustion is represented in the domain lifecycle model; a separate retry scheduler or orchestration mechanism is outside the current scope.
- Refund events are recorded for auditability without implementing complete refund accounting.
- Concurrent webhook delivery, production observability, performance benchmarking, taxes and proration are outside the current scope.

The implementation prioritises correctness of the defined subscription and billing workflows over production-level feature completeness.