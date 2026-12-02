# Subscription & Billing Service: Test Approach
WIP: approach and test strategy

## 1. Understanding

The service handles subscriptions that move between four states: trialing, active, past_due and canceled. Changes come from API calls (create, cancel) and from webhooks sent by a payment provider (payment succeeded, failed, refunded).

I don't see this as a CRUD testing task. The risky parts are:

- invalid state changes (for example a canceled subscription coming back to life)
- the same webhook delivered twice
- webhooks arriving in the wrong order
- the payment provider declining or timing out
- the database and the API disagreeing about the current state

### Lifecycle

A subscription can move in these ways:

1. trialing to active: trial ends and the first charge succeeds
2. trialing to past_due: trial ends and the first charge fails
3. active to past_due: a recurring charge fails
4. past_due to active: a retry succeeds
5. past_due to canceled: retries are used up
6. active to canceled: canceled through the API
7. trialing to canceled: canceled through the API

Any other change is invalid and must be rejected or ignored, never silently accepted.

State changes can be triggered by:

- API operations
- Payment provider webhooks
- Billing retries

My focus is therefore on proving lifecycle correctness, persistence correctness and integration behaviour rather than building a full billing platform.

---

## 2. System Under Test

No implementation was provided, so I chose the Hybrid approach (Option 3).

I will create a lightweight TypeScript service fixture and focus the majority of the effort on the automation framework and validation strategy.

### Real Components

The API, the subscription lifecycle logic, and the stored data (subscriptions, invoices, webhook events, an audit log).

### Mocked / Simulated Components

#### Payment Provider

The service will call the provider through an interface (PaymentProvider), so tests can swap in a fake (FakePaymentProvider) that succeeds, declines or times out, and records what it was called with.

#### Webhook Delivery

Webhooks are simulated by the tests. The tests build and sign them, and also send bad ones (wrong signature, broken body).

---

## 3. Assumptions

To keep the exercise focused and within the expected timebox, I made the following assumptions:

### Plans

Two plans exist:

| Plan | Trial Days | Price |
|--------|--------|--------|
| Basic  | 14     | 1900 |
| Pro    | 0      | 4900 |

Pro has no trial, so it is charged straight away when created.

### Lifecycle States

Subscriptions can exist in:

- trialing
- active
- past_due
- canceled

### Cancellation

A canceled subscription is terminal and cannot be reactivated.

### Payment Failures

Payment failures move:

- trialing → past_due
- active → past_due

A provider timeout counts as a failed payment, never as a success.

### Retries

After the retry limit is reached (3 failed attempts in total):

- past_due → canceled

### Refunds

For simplicity:

- payment.refunded updates the invoice status
- payment.refunded does not change the subscription status

### Webhook responses

- duplicate or not-applicable events get a normal 200 response and are recorded
- bad or missing signature gets 401
- malformed payload gets 400

---

## 4. Test Strategy

The suite validates behaviour at multiple layers.

### API Validation

Validates:

- subscription creation
- subscription retrieval
- subscription cancellation
- webhook endpoint handling
- request validation
- error handling

Example scenarios:

- valid subscription creation
- unknown plan
- missing customer
- invalid webhook signature
- malformed webhook payload

---

### State Machine Validation

Validates every lifecycle transition required by the assignment.

#### Valid Transitions

```text
TRIALING -> ACTIVE
TRIALING -> PAST_DUE
TRIALING -> CANCELED

ACTIVE -> PAST_DUE
ACTIVE -> CANCELED

PAST_DUE -> ACTIVE
PAST_DUE -> CANCELED
```

#### Invalid Transitions

- CANCELED -> ACTIVE (for example a late payment.succeeded webhook)
- canceling an already canceled subscription
- a late payment.failed for an invoice that was already paid must not move an active subscription to past_due
- payment.refunded for an invoice that was never paid

The suite verifies that these transitions are rejected or ignored, and that nothing is saved for them.

---

### Database Validation

The following entities are verified:

- subscriptions
- invoices
- webhook_events
- audit_log

The tests validate that persisted data matches API-visible behaviour throughout the subscription lifecycle.

---

### Provider Interaction Validation

The payment provider is mocked.

Tests verify:

- provider call count
- call arguments
- billing amount
- customer id
- payment method id

Scenarios include:

- successful charge
- failed charge
- timeout
- no provider call when nothing should be charged (rejected request, duplicate webhook)

---

### End-to-End Validation

Full workflow scenarios validate, within a single test flow:

- API behaviour
- lifecycle changes
- provider interactions
- persistence changes

---

## 5. Design Patterns

### Builder Pattern

Used to create test data.

Benefits:

- readable scenarios
- reduced test duplication
- intention-revealing test setup

### Repository Pattern

Used for persistence access.

Benefits:

- persistence abstraction
- reusable assertions
- cleaner test code

### Adapter / Dependency Injection

Used around the payment provider (PaymentProvider interface, FakePaymentProvider in tests).

Benefits:

- no external dependency
- deterministic testing
- interaction verification

### State Transition Table

Lifecycle rules are centralised in a single transition validator.

Benefits:

- one source of truth
- illegal transitions become difficult to introduce
- easier lifecycle testing

---

## 6. Critical Invariants

The following business rules are validated throughout the suite.

### Subscription Rules

- An ACTIVE subscription must have a successful payment record.
- A CANCELED subscription never transitions again.
- API-visible status must match persisted status.

### Webhook Rules

- Duplicate webhook events must not create duplicate side effects.
- Duplicate webhook events must not create duplicate invoices.
- Each webhook event id is processed only once.

### Billing Rules

- Provider charges occur at most once per billing attempt.
- Plan pricing is applied consistently.
- Failed invoices cannot result in ACTIVE subscriptions.

---

## 7. Idempotency Strategy

Webhook idempotency will be implemented using event tracking.

Processing flow:

1. Receive webhook
2. Validate signature
3. Check existing event id
4. If it was already seen, ignore it and record the duplicate delivery
5. Process new events
6. Persist the processed event id

Scenarios covered:

- duplicate payment.succeeded
- duplicate payment.failed
- duplicate webhook delivery
- out-of-order delivery (for example payment.failed arriving after payment.succeeded for the same invoice)

The tests verify that no duplicate state changes or persistence side effects occur.

---

## 8. Persistence Strategy

The implementation will use in-memory repositories to keep the focus on test engineering rather than infrastructure.

Each test creates a fresh environment to ensure:

- isolation
- repeatability
- no stale data
- parallel-safe execution

Repositories are queried directly by assertions to verify persisted state.