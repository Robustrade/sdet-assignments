# Subscription billing SDET fixture

This submission contains a small Express/TypeScript service fixture and a Vitest/Supertest suite for subscription billing behavior.

## Requirements

- Node.js 22 or later
- npm

## Setup

```powershell
cd submission/anand-pawar
npm ci
```

## Run

```powershell
npm run check
npm start
```

## Test reports

The test runner writes Allure results to `allure-results` and structured NDJSON logs to `logs/test-execution.ndjson`.

```powershell
npm run test:report
npm run allure:open
```

`test:report` runs the suite, generates `allure-report`, and audits raw Allure results. The audit fails if test names or suite metadata are missing, or if an HTTP test lacks request payload, complete response, or cURL attachments. Each test includes request payload and headers, complete response status/headers/body, response duration, and a complete cURL command for replay.

To audit an existing report run:

```powershell
npm run report:audit
```

The HTTP fixture listens on `http://localhost:3000`. Set `PORT` to use a different port.

## Useful endpoints

```text
POST /subscriptions
GET  /subscriptions/:id
POST /subscriptions/:id/cancel
POST /subscriptions/:id/change-plan
POST /retry/:id
POST /webhooks/payment-provider
GET  /test/repositories
```

Create a basic trial subscription:

```json
{
  "customer_id": "cust_001",
  "plan": "basic",
  "payment_method_id": "pm_test_visa_4242"
}
```

Create a pro subscription to exercise the immediate-charge path. The fixture uses 1000 cents and 7 days for basic, and 4900 cents and 14 days for pro.

## Webhooks

Webhook bodies use HMAC SHA-256 over the raw JSON bytes. The test secret is `test-webhook-secret`.

```text
X-Provider-Signature: <lowercase hex HMAC>
```

A webhook payload needs `event_id`, `type`, `subscription_id`, `invoice_id`, `amount`, `currency`, and `sequence`. Supported types are `payment.succeeded`, `payment.failed`, and `payment.refunded`.

Invalid signatures return `401`. Malformed payloads return `400`. Unknown subscriptions or invoices return `404`. Valid duplicate and stale deliveries return `200` without repeating side effects.

## What is persisted

The fixture keeps state in memory for each test run:

- subscriptions
- invoices/payment attempts
- processed webhook events
- lifecycle audit entries

Use `/test/repositories` or the repository objects in tests to inspect state. Tests reset repositories and provider call queues through fixture construction and `beforeEach`-style setup is not needed for isolated fixture instances.

## Test areas

- creation, retrieval, cancellation, and plan changes
- validation failures, unknown customers, and invalid payment methods
- all documented lifecycle transitions
- immediate charge success, decline, timeout, retry, and exhaustion
- HMAC, malformed, unsupported, unknown-subscription, and unknown-invoice webhook handling
- duplicate events and stale success/failure ordering in both directions
- refunded and canceled subscription behavior
- provider call count and arguments
- persisted subscription, invoice, webhook, and audit state

## Assumptions

- This is a local minimal SUT, not a connection to a real payment provider.
- `basic` is trialing at creation; `pro` is charged immediately.
- Provider decline moves the subscription to `past_due`; timeout creates a pending invoice and leaves the state trialing or unchanged.
- Retry count defaults to three and can be changed in the fixture.
- Refund webhooks update the invoice/audit record but do not change the lifecycle state.
- Plan changes update the plan without a proration or charge in this fixture.
- Concurrent racing webhook delivery is not covered.

## Development discipline

Behavior-first tests were written around important invariants, followed by the minimum fixture support needed to make them pass. The suite and fixture were then refactored into typed clients, builders, repositories, provider abstractions, lifecycle rules, and reporting without changing the behavior under test.

## Structure

- `src/app.ts`: HTTP fixture and service behavior
- `src/domain.ts`: domain types and plan settings
- `src/lifecycle.ts`: lifecycle transition table
- `src/provider.ts`: provider interface and mock
- `src/repositories.ts`: in-memory persistence
- `src/builders.ts`: subscription and webhook builders
- `src/api-client.ts`: typed HTTP test client
- `tests/subscription.test.ts`: API, lifecycle, persistence, and webhook scenarios
