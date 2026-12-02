# Subscription & Billing Service — SDET Assignment

A TypeScript test solution and minimal service fixture for validating a
subscription billing workflow. It covers API behavior, lifecycle transitions,
SQLite persistence, payment-provider interactions, and signed webhooks.

## Approach

The assignment supplied no running service or API contract, so this solution
uses a small Express and SQLite fixture. Tests exercise its real HTTP and
persistence layers through Supertest and use an injected mock payment provider
instead of making real payment requests.

See [approach.md](approach.md) for the test strategy, API behavior, persistence
checks, design choices, and assumptions.

## Requirements

- Node.js 20 or later
- npm

## Install and run

```bash
npm ci
npm test
```

Other checks:

```bash
npm run type-check
npm run lint
npm run format:check
npm run verify
```

## What the solution covers

- Subscription creation, retrieval, cancellation, and immediate plan changes.
- Plan-specific trial and initial charge behavior.
- Payment success, decline, timeout, and retry scenarios.
- Lifecycle transitions and invalid transitions.
- Signed webhook validation, duplicate delivery, event ordering, and refunds.
- Persisted subscriptions, invoices, webhook events, delivery attempts, and
  audit events.

The database is isolated in memory for each test. The provider is a test double;
no real payment network calls or financial transactions occur.

## Project structure

```text
src/                 Express fixture, domain, services, repositories and types
clients/             Typed Supertest API clients
builder/             Test data builders
fixtures/            Isolated database, app and provider setup
helpers/              Webhook signing utilities
integrations/         Webhook delivery simulator
assertions/           Reusable test assertions
tests/                API, lifecycle, payment, webhook and end-to-end scenarios
docs/                 Test strategy and PR description
```

## Main assumptions

- `basic` costs USD 19.00 and starts with a 14-day trial. `pro` costs USD 49.00
  and is charged immediately on creation. Amounts use minor currency units.
- Plan changes update the plan immediately, preserve `trialEndsAt`, and neither
  create an invoice nor call the provider. Existing invoices and their amounts
  remain unchanged.
- Plan changes do not implement proration, immediate upgrade charges, or
  scheduled downgrades. A retry reuses a pending invoice's stored amount and
  currency; a newly created retry invoice uses the current plan's configured
  price.
- Refund handling moves an active subscription to `past_due`; this is a fixture
  assumption, not a universal billing rule.
- A provider timeout leaves the invoice pending because the charge outcome may
  be uncertain. A retry reuses that invoice and idempotency key.

The fixture is intended for test engineering and is not production billing
software. More detail on scope and limitations is in [approach.md](approach.md).
