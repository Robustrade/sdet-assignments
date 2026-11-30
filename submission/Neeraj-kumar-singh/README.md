# Subscription billing validation suite

Automated tests for a subscription and billing fixture. The service under test is the small TypeScript app in `src/`. The payment provider is a fake. Read [TEST_STRATEGY.md](./TEST_STRATEGY.md) for assumptions, scope, patterns, and invariants.

## Setup

From this directory:

```bash
npm ci
npm test
npm run typecheck
npm run lint
npm run validate-schema
npm audit
```

`npm run lint` and `npm run build` both run `tsc --noEmit`. `npm run validate-schema` checks that the lifecycle table still contains every edge from the assignment.

## Layout

- `src/domain` — plan value objects, plan catalog factory, subscription state machine
- `src/persistence` — in-memory repositories for subscriptions, invoices, webhook receipts, and the audit log
- `src/payments` — `PaymentProvider` seam, fake provider, webhook HMAC
- `src/app` — billing service and HTTP server
- `tests/support` — fixture, API client, builders, assertions
- `tests/api`, `tests/lifecycle`, `tests/webhooks`, `tests/provider`, `tests/persistence`, `tests/flows`, `tests/schema` — scenarios

Seeded customers: `cust_001` / `pm_test_visa_4242` and `cust_002` / `pm_test_mastercard`. Plans: `basic` (1900 USD, 14-day trial) and `pro` (4900 USD, charge on create).
