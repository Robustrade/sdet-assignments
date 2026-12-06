# Subscription & Billing — SDET Assignment

A compact TypeScript/Vitest solution for the Robustrade Subscription & Billing assignment. It includes a small HTTP service fixture because the assignment does not ship a system under test. The fixture exists to make the automation executable; it is not intended to represent a production billing platform.

## Stack

- TypeScript, Node.js and Express for the fixture
- Vitest and Supertest for automated API/workflow tests
- In-memory repository for isolated persistence assertions
- HMAC-SHA256 webhook signature verification

## Run locally

Prerequisites: Node.js 20+ and npm.

```bash
npm install
npm test
npm run typecheck
npm start
```

The service listens on port 3000 by default. Set `PORT` to change it.

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/subscriptions` | Create a subscription |
| GET | `/subscriptions/:id` | Retrieve a subscription |
| POST | `/subscriptions/:id/cancel` | Cancel a subscription |
| POST | `/webhooks/payment-provider` | Process a signed payment webhook |

Webhook signature: `X-Provider-Signature` is the lowercase hex HMAC-SHA256 of the exact JSON request body. The fixture secret is `assignment-test-secret` and is test-only.

Example creation body:

```json
{"customer_id":"cust_001","plan":"pro","payment_method_id":"pm_test_visa_4242"}
```

## Reviewer guide

A useful reading order is:

1. `src/domain/types.ts` — understand the data contracts first.
2. `src/domain/subscription-state.ts` — see which subscription status changes are legal.
3. `src/application/subscription-service.ts` — follow the main business workflows.
4. `src/http/app.ts` — see how HTTP requests reach the service and how errors are returned.
5. `src/infrastructure/` — review the in-memory repository, payment-provider test double and webhook signature helper.
6. `tests/` — read the scenarios that verify API behavior, state transitions, provider outcomes and webhook handling.

The source files use consistent indentation and include comments at important boundaries and non-obvious decisions. Comments explain intent; the tests demonstrate expected behavior.

## Architecture

- `domain/`: typed entities, builders, domain errors and the explicit lifecycle transition table.
- `application/`: subscription use cases and business orchestration.
- `infrastructure/`: in-memory repository, payment-provider port/test double and webhook signing.
- `http/`: Express routes and request validation.
- `testkit/`: isolated fixture wiring seed data, service, app and test doubles.
- `tests/`: API, lifecycle, persistence, webhook and provider scenarios.
- `docs/`: traceability, strategy and proposed PR description.

## Design choices

1. **State machine / State-style transition table:** all lifecycle changes pass through `SubscriptionStateMachine`; illegal transitions fail with a conflict instead of silently mutating a status.
2. **Builder:** `CustomerBuilder`, `SubscriptionRequestBuilder` and `WebhookBuilder` keep test setup focused on scenario intent.
3. **Strategy / Adapter seam:** `PaymentProvider` is an interface. `MockPaymentProvider` records arguments and can return success, decline or timeout without external network access.
4. **Repository pattern:** tests inspect persisted records through `InMemoryRepository`, rather than scattering storage details through assertions.

## What is real and what is simulated

Real within this repository: HTTP routing, request validation, HMAC verification, domain transition rules, application orchestration and test assertions. Simulated: payment provider, persistence (in-memory maps), and provider webhook delivery. No real payment credentials or external service are used.

## Important assumptions and limitations

- Plans are seeded as `basic` ($19.00, 14-day trial) and `pro` ($49.00, 7-day trial); both default to trial-first. Tests switch the `pro` plan to immediate-charge mode to exercise provider outcomes.
- Amounts are integer minor units; currency is USD for the fixture.
- Webhook events are keyed by `event_id`. A replay is a no-op. A paid invoice cannot be regressed by a later failure event for the same invoice. Canceled subscriptions are terminal.
- The in-memory repository is intentionally process-local and does not model transaction isolation, durable storage, or multi-process concurrency.
- Webhook event processing is sequential in this fixture. A production implementation must atomically claim event IDs and update invoice/subscription state in a database transaction to prevent concurrent duplicate delivery.
- Retry scheduling, proration, tax, multi-currency, authentication/authorization and production-grade observability are out of scope.
- The service fixture is intentionally minimal. A production implementation would require transactional event claiming, durable uniqueness constraints, outbox handling, retry policy, and concurrency/race tests.

See [Test Strategy](docs/TEST_STRATEGY.md), [Requirement Traceability](docs/REQUIREMENT_TRACEABILITY.md), and [PR Description](docs/PR_DESCRIPTION.md).
