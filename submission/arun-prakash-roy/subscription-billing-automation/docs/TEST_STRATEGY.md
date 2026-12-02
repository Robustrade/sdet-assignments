# Test Strategy

## Objective

Validate API behavior, subscription lifecycle transitions, persistence,
webhook processing and payment-provider interactions for a stateful billing
workflow.

## System under test

No running service or API contract was supplied. The project therefore builds
Option 2 from the assignment: a minimal Express service fixture with SQLite
persistence. Tests exercise its HTTP interface through Supertest.

## Test coverage

| Area        | Scenarios                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| API         | Create, retrieve, cancel, change plan in both directions, invalid plan, unknown customer, missing fields            |
| Lifecycle   | Trial success/failure, recurring failure, retry success, retry exhaustion, cancellation                             |
| Webhooks    | Valid/invalid signature, malformed body and identifiers, duplicate delivery, event ordering, refund eligibility     |
| Provider    | Immediate success, decline, uncertain timeout, same-key timeout retry, retry decline, call arguments and call count |
| Persistence | Subscription, invoice, webhook event, duplicate delivery attempts and audit records                                 |

The database also stores `webhook_delivery_attempts` separately from unique
`webhook_events`, allowing the original event to remain unique while duplicate
HTTP deliveries are still auditable.

## Invariants

- A canceled subscription cannot transition to another state.
- A subscription becomes active after a successful persisted payment.
- A declined or timed-out immediate payment does not leave the subscription active.
- A repeated event ID does not repeat billing side effects.
- A failed event arriving after a successful event for the same paid invoice does
  not regress the subscription.
- A refund is accepted only for a paid invoice, and a refunded invoice cannot be
  restored by a later payment event.
- An uncertain payment outcome keeps its invoice pending so a retry can reuse
  the same provider idempotency key.
- A rejected creation request does not invoke the payment provider.
- API-visible subscription state must match the persisted subscription record.

## Plan configuration

| Plan  |     Price |   Trial | Creation behavior                                      |
| ----- | --------: | ------: | ------------------------------------------------------ |
| basic | USD 19.00 | 14 days | Starts trialing; first successful payment activates it |
| pro   | USD 49.00 |    None | Charges immediately through the provider interface     |

Amounts are stored in minor currency units.

Plan changes are immediate updates to the subscription's `plan` field. They
preserve the existing trial end date, do not create an invoice or invoke the
provider, and leave existing invoice rows and amounts unchanged. Unknown plans
and subscriptions return 400 and 404 respectively; canceled subscriptions and
requests for the already-active plan return 409. This fixture does not model
proration, immediate upgrade charges, or scheduled downgrades. Retrying an
existing pending invoice uses its persisted amount and currency even if the
subscription's plan has since changed; creating a new retry invoice uses the
current plan's configured price.

## Test isolation

Each test creates a new in-memory SQLite database, a fresh provider test double,
a fresh Express application and unique customer data. The database is closed
in test teardown.

## Mock boundary

The payment provider interface is injected into the service. The Vitest test
double uses `vi.fn()` to record and assert provider calls. Webhook requests are
not mocked: they are sent over HTTP to the Express webhook route and signed
using HMAC-SHA256 over the raw JSON body.

## Known limitations

The service is a test fixture, not a production implementation. Refund policy,
retry scheduling, proration, immediate upgrade charges, and scheduled
downgrades require additional domain contracts before they can be tested
without inventing behavior.
