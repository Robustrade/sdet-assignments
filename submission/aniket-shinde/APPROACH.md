
# SDET Assignment – Understanding & Test Approach

## 1. Understanding of the Assignment

The assignment focuses on validating a Subscription & Billing Service built around subscription lifecycle management, billing operations, payment provider integration, and webhook processing.

The primary objective is to verify correctness, reliability, and consistency across APIs, database operations, and payment workflows.

## 2. Test Strategy

I plan to cover the following testing levels:

- Unit Testing: Business rules, state transitions, validation, and utility functions.
- API Testing: Request validation, response codes, response payloads, and error handling.
- Integration Testing: Interaction between API, persistence layer, billing service, and payment provider.
- End-to-End Testing: Complete subscription and billing workflows.

## 3. Key Scenarios

- Subscription creation, activation, cancellation, and lifecycle transitions.
- Successful and failed payment processing.
- Duplicate API requests and idempotency handling.
- Duplicate, delayed, and out-of-order webhook events.
- Retry handling and partial failures.
- Refund processing and reconciliation.
- Concurrent billing and cancellation operations.
- API response and persisted data consistency.

## 4. Mocking Strategy

The payment provider will be mocked to simulate successful payments, failures, retries, and refunds.

Database behavior will be validated through the available persistence implementation. The limitations of an in-memory database simulation will be documented.

## 5. Design and Maintainability

The test solution will follow a modular structure with reusable API clients, test fixtures, test data, assertions, and clear separation of test scenarios.

Object-oriented design and appropriate design patterns will be used to improve maintainability and readability.

## 6. Validation

The solution will be validated using:

- `npm install`
- `npm test`
- `npm run build`

## 7. Expected Outcome

The objective is to provide reliable automated coverage of critical subscription and billing workflows, with special attention to idempotency, transaction failures, retries, concurrency, and data consistency.
