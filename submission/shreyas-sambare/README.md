
# Subscription & Billing Service — SDET Assignment

## 1. Project Overview

This project implements a subscription and billing service with automated tests covering subscription lifecycle management, payment processing, recurring billing, retries, webhook processing, API behavior, and database persistence.

The focus is on validating business logic and data consistency, rather than only checking API response codes.

## 2. Technology Stack

- TypeScript
- Node.js
- Express.js
- Vitest
- Supertest
- SQLite
- better-sqlite3
- Mock Payment Provider

## 3. Project Structure

```text
submission/shreyas-sambare/
├── src/
│   ├── builders/
│   ├── database/
│   ├── models/
│   ├── providers/
│   ├── repositories/
│   ├── services/
│   └── states/
├── tests/
│   ├── api/
│   ├── fixtures/
│   ├── integration/
│   ├── lifecycle/
│   ├── models/
│   ├── persistence/
│   ├── providers/
│   └── webhooks/
├── package.json
├── package-lock.json
├── tsconfig.json
├── vitest.config.ts
└── README.md
```

## 4. Prerequisites

- Node.js 20 or later
- npm

Check your versions:

```bash
node -v
npm -v
```

## 5. Installation

Navigate to the solution directory:

```bash
cd submission/shreyas-sambare
```

Install dependencies:

```bash
npm install
```

## 6. Running Tests

Run the complete test suite:

```bash
npm test
```

Run tests in watch mode:

```bash
npm run test:watch
```

Run a specific test suite:

```bash
npx vitest run tests/lifecycle
npx vitest run tests/api
npx vitest run tests/webhooks
npx vitest run tests/persistence
npx vitest run tests/providers
```

## 7. HTML Test Report

Generate an HTML test report:

```bash
npm run test:report
```

Vitest generates the HTML report in the `html` directory.

On macOS, open it using:

```bash
open html/index.html
```

The report provides a visual view of test execution and individual test results.

## 8. TypeScript Validation

Run TypeScript validation:

```bash
npm run typecheck
```

This checks for TypeScript compilation errors without generating build files.

## 9. Starting the API Server

Start the development server:

```bash
npm run dev
```

### Implemented API endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/subscriptions` | Create a subscription |
| GET | `/subscriptions/:id` | Retrieve a subscription |
| POST | `/subscriptions/:id/cancel` | Cancel a subscription |
| POST | `/subscriptions/:id/charge` | Process a payment attempt |
| POST | `/webhooks/payment` | Process a payment webhook |

## 10. Implemented Test Scenarios

### Subscription lifecycle
- Subscription creation
- Trial period validation
- Successful and failed payments
- Subscription state transitions
- Invalid state transition handling

### Payment and retry workflows
- Successful payment processing
- Payment declines
- Provider timeout handling
- Payment retries
- Maximum retry attempts
- Payment idempotency keys
- Provider call count validation

### Recurring billing
- Successful recurring payment
- Recurring payment failure
- Separate invoice creation for billing cycles
- Recovery after recurring payment failure
- Preventing recurring billing after cancellation

### Webhook processing
- Successful payment events
- Failed payment events
- Refund events
- Duplicate webhook delivery
- Out-of-order payment events
- Amount and currency validation
- Canceled subscription protection
- Missing invoice handling

### API and persistence
- API request and response validation
- Invalid input handling
- Subscription, invoice, and payment persistence
- Webhook event persistence
- Audit event persistence
- Database transaction rollback behavior

## 11. Design Approach

- **State Machine:** Explicitly validates subscription state transitions.
- **Dependency Injection:** Payment provider is injected into the subscription service.
- **Provider Abstraction:** Separates payment processing from subscription business logic.
- **Repository:** Separates webhook persistence operations.
- **Database Transactions:** Keeps related webhook database updates consistent.
- **Idempotency:** Uses webhook event IDs and payment idempotency keys to prevent duplicate processing.

## 12. Implementation Notes

- SQLite is configured as an in-memory database.
- The payment provider is mocked; no real payment gateway is connected.
- The mock provider supports successful payments, declines, and timeouts.
- A provider timeout leaves the payment attempt pending.
- Recurring billing is implemented and tested at the service level.

## 13. Quick Execution Reference

```bash
npm install
npm test
npm run typecheck
npm run test:report
```

Open the generated HTML report:

```bash
open html/index.html
```
