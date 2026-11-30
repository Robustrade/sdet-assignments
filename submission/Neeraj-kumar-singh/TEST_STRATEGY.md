# Test strategy — Subscription & Billing Service

## Approach

No service was provided in this repository, so this submission is **Option 3 (hybrid)**:

- a minimal TypeScript fixture that implements the subscription lifecycle, invoices, webhook intake, and audit log
- a fake payment provider injected through a `PaymentProvider` interface
- an HTTP API exercised by a typed client, with persistence checked through repositories

The fixture exists so the tests can prove behavior. It is not a production billing platform.

## Assumptions

- Customers are seeded before a subscription can be created. `cust_001` has `pm_test_visa_4242`. `cust_002` has `pm_test_mastercard`. Unknown customers and unattached payment methods are rejected.
- Two plans live in one catalog:
  - `basic`: 1900 USD, 14-day trial, created as `trialing`, no charge yet
  - `pro`: 4900 USD, no trial, so creation charges immediately and then moves `trialing → active` or `trialing → past_due`
- A zero-length trial is implemented as "insert `trialing`, charge, then transition". A provider timeout rolls that insert back, so no subscription or invoice remains.
- `POST /subscriptions/{id}/bill` is the billing-job seam. It is how tests end a trial, fail a renewal, or retry a past-due charge. The real scheduler is out of scope.
- Three failed charges cancel the subscription. The count includes the failure that first moved it to `past_due`. A failure that does not exhaust retries leaves the subscription in `past_due` (no new transition).
- `past_due` cannot be canceled through the API. The diagram only allows API cancel from `trialing` and `active`. Exhausted retries are the only `past_due → canceled` path.
- `payment.refunded` marks the invoice refunded and does not change subscription status. Entitlement is not revoked in this fixture.
- Webhook `amount` must match the plan price and `currency` must be `USD`.
- Signature is HMAC-SHA256 over the raw body, hex-encoded, in `X-Provider-Signature`.
- The HTTP server may process requests concurrently. Billing attempts for the same subscription are serialized in the service; concurrent webhook delivery is not serialized or tested.

## Scope

In scope:

- API create, get, cancel, and the bill seam
- validation failures and webhook HTTP failures (wrong-secret and tampered-body signatures, malformed body, unknown subscription) before business rules run
- every lifecycle edge in the assignment diagram
- at least two illegal transitions
- duplicate `event_id`, stale `payment.failed` after `payment.succeeded` for the same invoice
- persisted subscriptions, invoices, webhook receipts, and audit events
- payment-provider call count and arguments, including decline and timeout

Out of scope:

- UI, real card networks, proration, tax, multi-currency, dunning email content
- concurrent delivery of two webhooks
- a production database, auth, or deployment

## What is real vs mocked

| Piece | Role |
| --- | --- |
| HTTP routes, state machine, repositories, signature check | Real fixture code under test |
| `MemoryDatabase` | Real queryable persistence for a single test process. Not durable across runs. |
| `FakePaymentProvider` | Test double. Records every `charge` and returns success, decline, timeout, or throws a scripted provider error. |
| `RecordingNotifier` | Test double for the "notify once" side effect. |
| Webhook signer in the test suite | Test harness. It builds the raw body and the signature the fixture verifies. |

Each test builds its own database, provider, and server, then closes the port. Nothing is reused, so a previous test cannot leave a stale `event_id` or subscription behind.

## Levels

1. API contract and validation, including webhook authentication as its own checks.
2. State machine, both as a transition table and through HTTP triggers.
3. Persistence invariants after each stage.
4. Mock provider interactions.
5. One end-to-end path from create, through a charge, to stored rows and provider arguments.

## API contracts

`POST /subscriptions`

```json
{ "customer_id": "cust_001", "plan": "pro", "payment_method_id": "pm_test_visa_4242" }
```

`GET /subscriptions/{id}` returns the same shape: `id`, `customer_id`, `plan`, `payment_method_id`, `status`, `failure_count`.

`POST /subscriptions/{id}/cancel` and `POST /subscriptions/{id}/bill` return that shape on success.

`POST /webhooks/payment-provider` with header `X-Provider-Signature` and body:

```json
{
  "event_id": "evt_8c1f4f0b",
  "type": "payment.succeeded",
  "subscription_id": "sub_0001",
  "invoice_id": "inv_001",
  "amount": 1900,
  "currency": "USD"
}
```

Success outcomes are `applied`, `duplicate`, `ignored`, or `stale`. Signature failures are `401` and are not stored. Malformed bodies are `400` and are not stored.

## Lifecycle

```text
trialing --(trial ends, first charge succeeds)--> active
trialing --(trial ends, first charge fails)------> past_due
active   --(recurring charge fails)---------------> past_due
past_due --(retry charge succeeds)----------------> active
past_due --(retries exhausted)--------------------> canceled
active   --(API cancel)---------------------------> canceled
trialing --(API cancel)---------------------------> canceled
```

Webhook triggers cover the same status pairs (`payment.succeeded`, `payment.failed`) plus ignore rules. The table in `SubscriptionStateMachine` is the only place a status is allowed to change. Initial insert is always `trialing`.

Illegal cases the suite proves:

- `canceled` plus `payment.succeeded` stays `canceled` and writes no successful invoice
- `canceled` plus `payment.failed` is ignored and does not create an invoice
- API cancel of a `past_due` subscription is rejected and the row stays `past_due`

Also required, and covered: a `payment.failed` webhook for an invoice that is already `succeeded` does not move an `active` subscription backward.

## Persistence

Entities in `MemoryDatabase`:

- `customers` (seed)
- `subscriptions`
- `invoices` (`succeeded` or `failed`, plus `refunded`)
- `webhook_events` (`event_id`, outcome, `deliveryCount`)
- `audit` (created, transition, webhook ignored/stale, refund, duplicate delivery)

Invariants asserted from repositories, not from ad hoc queries inside scenario bodies:

- API JSON and the subscription row agree
- `active` implies at least one `succeeded` invoice
- a declined path does not write a `succeeded` invoice
- provider references are persisted on invoices; audit details, ordering, and timestamps are coherent; rejected creates leave no audit rows
- the same `event_id` stores one webhook row; the second delivery only increments `deliveryCount`
- a duplicate delivery does not insert a second invoice and does not notify again
- invoice amount and currency match the plan catalog
- timestamps parse, and `updatedAt` is not earlier than `createdAt`

## Idempotency and ordering

The raw-body HMAC authenticates webhook transport. After signature and JSON checks, `event_id` is the idempotency key. A known id is accepted only when its parsed payload fingerprint matches; a conflicting reuse is rejected. A matching duplicate increments `deliveryCount`, returns `duplicate`, and skips invoices, transitions, and notifications.

A failed webhook whose `invoice_id` already has status `succeeded` is stored as `stale` and does not change the subscription. That is the out-of-order case.

Synchronous charges use idempotency keys `create_{subscriptionId}` and `bill_{subscriptionId}_{attempt}` so assertions can see which attempt was sent. The fake does not dedupe those keys; the service is what must call `charge` once per attempt.

## Design patterns

- **State table** — `SubscriptionStateMachine`. Illegal triggers throw, so call sites cannot assign an arbitrary status string.
- **Value object** — `Plan`. Price, currency, and trial length live on the plan object. Call sites ask `requiresImmediateCharge()` instead of branching on plan id.
- **Factory** — `PlanCatalog.createDefault()` builds the plan set in one place.
- **Builder** — `SubscriptionRequestBuilder` and `WebhookPayloadBuilder` in the test suite.
- **Repository** — `CustomerRepository`, `SubscriptionRepository`, `InvoiceRepository`, `WebhookEventRepository`, `AuditLogRepository`. Tests read through these types.
- **Injected provider seam** — `PaymentProvider`, with `FakePaymentProvider` in tests. `BillingService` depends on the interface only.

## How to run

From `submission/Neeraj-kumar-singh`:

```bash
npm ci
npm test
npm run typecheck
npm run lint
npm run validate-schema
npm audit
```

`npm run lint` is `tsc --noEmit`. There is no separate style linter; the TypeScript compiler is the lint gate. `validate-schema` checks that the transition table still contains every edge in the diagram.

## Limitations

- Persistence is in-memory. It is queryable and isolated per test, and it will not catch SQL, transaction-isolation, or migration bugs.
- Billing attempts for the same subscription are serialized. Concurrent webhook delivery is not serialized or proven, and a production database would need transactional idempotency protection.
- Refunds do not cancel or credit a subscription.
- Immediate-charge creation is modeled as a zero-length trial plus a charge, not as a separate "active at insert" path.
- The bill route stands in for a clock-driven billing worker. Trial length is stored and asserted via the plan catalog; the suite does not sleep for 14 days.
- Provider timeout on create deletes the new row. Timeout on a later bill leaves the previous state untouched and writes no invoice.
