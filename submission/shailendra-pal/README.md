# Subscription & Billing Service – SDET Assignment

## 1. Overview

This submission demonstrates an automated quality assurance strategy for a Subscription and Billing Service, focusing on API validation, subscription lifecycle management, payment processing, webhook reliability, database consistency and financial integrity.

A lightweight application fixture has been implemented to provide a controlled and reproducible environment for executing automated tests without requiring external infrastructure or a live payment gateway.

The primary objective is to demonstrate automation design, risk-based testing, transactional reasoning and cross-layer business validation rather than building a production-ready billing platform.

## 2. Technology Stack

| Technology | Purpose |
|---|---|
| TypeScript | Type-safe application and automation development |
| Node.js | Runtime environment |
| Express.js | Lightweight REST API fixture |
| Jest | Test execution, assertions, mocking and coverage |
| Supertest | REST API automation |
| SQLite / better-sqlite3 | Database persistence and SQL validation |
| Node.js Crypto | HMAC webhook signature generation and verification |
| npm | Dependency management and execution |

## 3. Prerequisites

- Node.js 22 LTS recommended
- npm
- Git

No external database, payment gateway, API credentials or cloud infrastructure is required.

## 4. Installation

Clone the repository and navigate to the submission directory.

```bash
git clone https://github.com/pal-shailendra/sdet-assignments.git
cd sdet-assignments
git checkout solution/shailendra-pal
cd submission/shailendra-pal
npm ci
```

## 5. Test Execution

### Compile the project

```bash
npm run build
```

### Execute the complete regression suite

```bash
npm test
```

### Execute a specific test suite

```bash
npm test -- tests/api/subscriptions.spec.ts
```

### Execute end-to-end lifecycle tests

```bash
npm test -- tests/integration/subscriptionLifecycle.spec.ts
```

### Generate code coverage

```bash
npm run test:coverage
```

The HTML coverage report is generated at:

```text
coverage/lcov-report/index.html
```

### Detect resource leaks

```bash
npm test -- --detectOpenHandles
```

### Execute test suites in parallel

```bash
npx jest --maxWorkers=2
```

## 6. Project Structure

```text
submission/shailendra-pal/
├── src/
│   ├── database/
│   ├── models/
│   ├── providers/
│   ├── repositories/
│   ├── routes/
│   ├── services/
│   ├── utils/
│   └── app.ts
├── tests/
│   ├── api/
│   ├── builders/
│   ├── helpers/
│   ├── integration/
│   ├── unit/
│   └── webhooks/
├── APPROACH.md
├── TEST_SCENARIOS.md
├── REQUIREMENT_TRACEABILITY.md
├── TEST_EXECUTION_REPORT.md
├── AI_USAGE.md
├── README.md
├── jest.config.js
├── tsconfig.json
├── package.json
├── package-lock.json
└── .gitignore
```

## 7. Automation Architecture

The automation framework follows a layered approach with separation between test data creation, API interactions, application logic, database assertions and external dependency simulation.

```mermaid
flowchart TD
    A[Jest Test Suites] --> B[Test Data Builders]
    A --> C[Supertest API Client]
    B --> C
    C --> D[Express Application Fixture]
    D --> E[Subscription and Billing Services]
    E --> F[Subscription State Machine]
    E --> G[Repository Layer]
    G --> H[SQLite Database]
    E --> I[Mock Payment Provider]
    A --> J[Database Assertions]
    J --> H
    A --> I
```

### Design Patterns

- **Builder Pattern:** Creates reusable and customizable subscription and webhook test data.
- **Repository Pattern:** Separates database operations from business logic.
- **State Machine Pattern:** Controls valid subscription lifecycle transitions.
- **Dependency Injection:** Allows controlled injection of the database, payment provider and clock.
- **Test Double / Mock Pattern:** Simulates payment success, failure, timeout and recovery.
- **API Client Abstraction:** Centralizes reusable API interactions.

## 8. API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | /subscriptions | Create subscription |
| GET | /subscriptions/:id | Retrieve subscription |
| POST | /subscriptions/:id/bill | Process billing |
| POST | /subscriptions/:id/retry | Retry payment |
| POST | /subscriptions/:id/cancel | Cancel subscription |
| PATCH | /subscriptions/:id/plan | Change subscription plan |
| GET | /subscriptions/:id/invoices | Retrieve invoice history |
| GET | /subscriptions/:id/payments | Retrieve payment history |
| POST | /webhooks/payment-provider | Process payment webhook |
| GET | /health | Application health check |

Billing and retry endpoints provide deterministic control over billing workflows for automated testing.

## 9. Subscription Lifecycle

The following seven lifecycle transitions are implemented and covered by automated tests.

```mermaid
stateDiagram-v2
    [*] --> Trialing
    Trialing --> Active: Payment succeeded
    Trialing --> PastDue: Payment failed
    Active --> PastDue: Renewal failed
    PastDue --> Active: Retry succeeded
    PastDue --> Canceled: Retries exhausted
    Active --> Canceled: Customer cancellation
    Trialing --> Canceled: Customer cancellation
    Canceled --> [*]
```

Canceled subscriptions cannot be reactivated by delayed payment events.

## 10. Test Coverage

### API Testing

- Subscription creation with and without trial
- Mandatory field validation
- Invalid subscription plans
- Unknown customer validation
- Payment method ownership validation
- Subscription retrieval and cancellation
- Plan upgrades and downgrades
- Billing and payment retry operations

### Payment Provider Testing

- Successful and failed payments
- Timeout before payment processing
- Timeout after successful payment processing
- Payment recovery using idempotency keys
- Duplicate charge prevention
- Provider request argument validation
- Idempotency key conflict validation

### Webhook Testing

- HMAC signature validation
- Invalid and missing signatures
- Tampered and malformed payloads
- Duplicate and concurrent deliveries
- Delayed and out-of-order events
- Payment success and failure notifications
- Full refund notifications
- Amount, currency and provider reference validation
- Transactional rollback and event redelivery
- Delivery audit verification

### Database and Financial Validation

- API and database consistency
- Foreign key constraints
- Unique payment and event identifiers
- Transaction rollback
- Invoice and payment reconciliation
- Duplicate payment prevention
- Lifecycle and financial invariants
- Cross-customer payment isolation

### End-to-End Testing

Complete subscription journeys validate trial creation, activation, renewal failure, payment recovery, plan changes, cancellation and delayed webhook processing.

## 11. Failure Simulation and Recovery

The mock payment provider supports controlled outcomes:

- succeeded
- failed
- timeout
- timeout_after_charge

The timeout-after-charge scenario simulates a payment being successfully processed externally while the application fails to receive the response.

Recovery uses the original idempotency key to retrieve the existing payment result and avoid duplicate financial transactions.

Database triggers are used in selected tests to simulate persistence failures and verify transaction rollback and subsequent recovery.

## 12. Business Invariants

Reusable SQL-based assertions validate the following conditions:

- Active subscriptions have recorded successful payment history.
- Canceled subscriptions have no scheduled future billing.
- Active subscriptions have a valid billing schedule.
- Successful payment recovery resets failed attempts.
- An invoice cannot have multiple successful charges.
- Payment amount and currency match the corresponding invoice.
- Paid invoices have corresponding successful payment records.
- Finalized payments contain provider references.
- Database relationships remain consistent.

Under the fixture refund policy, a subsequently refunded payment remains part of the successful payment history.

## 13. Test Isolation and Determinism

Each test initializes an independent in-memory SQLite database and mock payment provider.

Database connections are closed after execution.

An injectable clock enables deterministic testing of trial expiry, renewal dates and billing boundaries without real-time waiting.

No external payment gateway or network