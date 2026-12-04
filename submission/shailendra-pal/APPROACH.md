# Subscription & Billing Service — Test Approach

## 1. Understanding and objective

The goal is to validate subscription and billing correctness across HTTP APIs, lifecycle rules, persistence and payment-provider interactions. A successful HTTP response alone is not sufficient: the resulting subscription, invoice, payment and event records must agree, and retries must not introduce unintended financial effects.

This document describes the proposed approach before implementation. No tests have been executed yet.

## 2. System under test and technology

I propose a lightweight Node.js/TypeScript service fixture using Express, with Jest for test execution and mocking, Supertest for HTTP requests, and an in-memory SQLite database for independently queryable persistence. The fixture will implement only the behavior needed to exercise the assignment. HTTP routing, business logic, signature verification and database operations will be real within the fixture; the external payment provider and clock will be controlled test doubles. No real payment or external network call is required.

## 3. Scope and assumptions

- Cover creation, retrieval, cancellation, plan rules, billing attempts, retries and payment webhooks. Include a minimal plan-change contract if time permits; document any omitted coverage.
- Proposed plan configuration: basic = USD 19/month with 7-day trial; pro = USD 49/month with 14-day trial. These values are illustrative, not supplied business requirements. Amounts are stored in integer cents. A zero-trial configuration will exercise immediate charging.
- Use seeded customers and payment methods. Invalid references are rejected before charging or persisting a subscription.
- Use a controllable clock and explicit billing trigger rather than waiting for real trial periods. A proposed maximum of three failed attempts will exercise retry exhaustion. Timeouts are ambiguous outcomes, not confirmed declines; retry the same logical attempt with the same provider idempotency reference or reconcile its outcome before initiating another charge.
- Cancellation is terminal and prevents subsequent billing. A refund is recorded against its original payment without automatically changing subscription state; entitlement/refund policy is unspecified.
- Plan changes, if implemented, take effect at the next billing cycle without proration. Exact refund, retry and plan-change rules are assumptions to be confirmed.

## 4. Proposed API contracts

| Method and path | Validation |
| --- | --- |
| POST /subscriptions | Customer, plan, payment method; 201 on creation, 400 for invalid input |
| GET /subscriptions/{id} | 200 with subscription details; 404 for unknown ID |
| POST /subscriptions/{id}/cancel | 200 for valid cancellation; 409 for repeated or invalid cancellation |
| POST /webhooks/payment-provider | 200 for accepted or safely ignored events; 401 for invalid/missing signature; 400 for malformed payload |
| PATCH /subscriptions/{id}/plan (proposed) | 200 for valid scheduled plan change; 400/404/409 for invalid input, unknown subscription or invalid state |

Status codes and the additional plan-change endpoint are proposed fixture contracts. Webhook payloads contain event ID, type, subscription ID, invoice ID, amount and currency. Validate required fields, types, references and billing amounts. Verify X-Provider-Signature using HMAC-SHA256 over the exact raw request body and a test secret.

## 5. Test strategy and priority coverage

| Area | Planned scenarios |
| --- | --- |
| API contract | Valid creation/retrieval/cancellation, response shape, invalid plan, missing fields, unknown customer/payment method/subscription, repeated cancellation |
| Lifecycle | Trial to active on success; trial to past_due on failure; active to past_due on recurring failure; past_due to active on successful retry; past_due to canceled on exhaustion; active and trialing to canceled via API |
| Invalid transitions | Canceled to active via late success; canceled to past_due via late failure; other disallowed transitions via table-driven checks |
| Plan rules | Different prices/trial lengths, no premature charge, immediate billing for zero-trial configuration, correct renewal amount |
| Provider | Success, decline, timeout; exact amount, customer, payment method, reference and call count; no calls for rejected requests or webhook replay |
| Webhooks | Valid, unsigned, forged and malformed events; success, failure and refund; duplicate event IDs; delayed failure after success for same invoice; distinct event IDs referencing the same successful payment |
| Persistence | Verify subscription state, invoice/payment status and references, audit history, absence of duplicate or contradictory records |
| Recovery | Inject persistence failure after provider success; replay/reconcile using the original attempt reference; verify no second charge and eventual consistency |
| End-to-end | Create, complete trial, pay, fail renewal, retry, cancel, then deliver late webhook; verify API, database and provider at each stage |

Mandatory coverage takes priority over concurrent delivery and additional plan-change cases. Tests will use explicit expected outcomes rather than deriving expected values from the service implementation.

## 6. Lifecycle and webhook reliability

A centralized transition table will control lifecycle changes. Invalid transitions will be rejected or safely ignored without unintended financial effects. Initial state for immediate billing will depend on the confirmed payment outcome.

Webhook processing will verify the signature before accepting an event. A unique processed-event ID and invoice/payment business references will protect against replay and repeated financial effects. Delivery audit records will distinguish processed, duplicate, stale and rejected business events. A stale failure for an already-paid invoice must not regress its status; a genuine failure for a new renewal invoice may do so. Event deduplication and related business updates will be committed atomically so a failed transaction does not permanently mark an unprocessed event as complete.

## 7. Persistence validation and invariants

| Entity | Independent checks |
| --- | --- |
| subscriptions | ID, customer, plan, status, trial dates, cancellation timestamp |
| invoices | Subscription reference, amount, currency, billing period, status |
| payments / attempts | Invoice reference, provider reference, outcome, amount, attempt count |
| webhook_events | Unique processed event ID, event type, processing outcome |
| delivery/audit log | Subscription/event references, timestamps, duplicate or ignored outcome |

Key invariants: active requires a persisted successful payment; canceled remains terminal; duplicate delivery cannot duplicate invoices, payments or charges; API state agrees with database state; billing uses the configured plan; failed requests produce no invalid business records. Each genuine billing attempt has a stable reference, and a replay must not create another charge.

Each test will create a fresh database and provider mock, seed known customers/plans, and close resources during teardown. Tests will query persisted records independently using a test-side reader and assert exact references, counts and values to avoid false positives from stale or unrelated records.

## 8. Architecture and design patterns

- **State machine / transition table:** centralizes permitted lifecycle transitions.
- **Builder:** creates readable customer, subscription and webhook test data with explicit overrides.
- **Dependency injection / payment adapter:** replaces the provider with configurable success, decline and timeout behavior.
- **Repository:** separates persistence access from business logic; a test-side reader independently queries stored records.

Proposed structure:

```text
src/          # HTTP fixture, billing logic, state machine, persistence
framework/    # API client, builders, provider fake, webhook simulator,
              # test fixture and business assertions
tests/        # API, lifecycle, webhook, provider, persistence, E2E specs
APPROACH.md   # Initial strategy
README.md     # Final setup, execution, coverage and limitations
```

## 9. Implementation and execution plan

1. Submit this approach before substantial implementation.
2. Set up the fixture, persistence, typed API client and test data builders.
3. Follow Red (failing test), Blue (minimal implementation), Green (refactor) for critical behavior.
4. Implement mandatory coverage, then optional scenarios if time allows.
5. Run the complete suite, review failures and document actual results, assumptions and tradeoffs. Target a simple `npm ci` and `npm test` workflow.

## 10. Limitations and tradeoffs

This is a test fixture, not a production billing platform. Passing tests demonstrate behavior of the fixture, not a deployed service or real payment gateway. In-memory SQLite is isolated and queryable but does not prove durability across process restarts or distributed database behavior. The provider fake cannot establish real provider compatibility. UI, load testing, distributed scheduling, taxes, multi-currency and complex proration are excluded. Concurrent webhook delivery is optional. Recovery tests will demonstrate modeled failure behavior, not production-grade distributed exactly-once processing.

## 11. Responsible AI usage

ChatGPT was used to help interpret the assignment and draft this initial strategy. Before submission I will review the proposed assumptions and design decisions, and during implementation I will validate the code and test outcomes. The final PR will disclose actual AI assistance and the review performed.
