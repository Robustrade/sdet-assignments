# Test Strategy – Subscription & Billing Service

I wrote this before most of the code, then updated it once the suite was working.
Anything that changed during implementation is called out inline.

## 1. System under test

No service was provided, so I went with **Option 3 (hybrid)**: a small Express +
SQLite service fixture under `src/`, and a test framework under `tests/` that drives it.

The fixture is intentionally small. It exists so the tests have something real to
break against – I didn't try to make it a production billing system.

### Assumptions I made

- Two plans:
  - `basic` – $19.00, **no trial**, charged at creation.
  - `pro` – $49.00, **14-day trial**, first charge when the trial ends.
- Billing period is 30 days. There is no real scheduler – tests call
  `runBilling(subscriptionId)` to simulate the cron job firing.
- A failed charge is retried on the next billing run. After **3 consecutive failed
  attempts** a `past_due` subscription is canceled (`retries exhausted`).
- Each billing attempt creates its own invoice. The invoice id is used as the
  idempotency key sent to the provider.
- Charge outcomes:
  - `succeeded` / `declined` come back synchronously from the provider client.
  - A **timeout** leaves the invoice `pending`. The real outcome arrives later via webhook.
- Webhooks are matched on `subscription_id` + `invoice_id`. Amount and currency must
  match the invoice or the event is ignored.
- Webhooks that are authentic but can't be applied (unknown subscription, stale event,
  canceled subscription) return `200` and are recorded as `ignored` – returning 4xx
  would just make the provider keep retrying something that will never apply.
- Only a bad signature (`401`) or a bad payload (`400`) is rejected at the HTTP layer,
  and those are **not** recorded in `webhook_events`.
- A `basic` subscription whose initial charge is declined/times out is **not created**
  (`402` / `504`), and nothing is persisted.
- Canceling is allowed from `trialing` and `active` only. `past_due → canceled` happens
  only through retries exhausted (that's what the lifecycle diagram says, so an API
  cancel from `past_due` is rejected with `409`).
- Two self-loops are allowed and documented: `active → active` on a renewal charge and
  `past_due → past_due` on a failed retry that hasn't hit the limit.

## 2. Scope

**In scope**
- API contract + validation for create / get / cancel
- Webhook HTTP handling: signature, malformed payload, schema
- Lifecycle transitions driven by API, billing runs, and webhooks
- Persistence: subscriptions, invoices, webhook_events, audit_log
- Payment provider interaction: call count, arguments, success/decline/timeout
- Idempotency and out-of-order webhook delivery

**Out of scope (on purpose)**
- Concurrent / racing webhook delivery (bonus item – see limitations)
- Notifications / emails as a side effect
- Proration, plan upgrades/downgrades, taxes, multi-currency
- A real provider client, real HTTP to a provider, real scheduler
- Performance and load
- Linting setup

## 3. What is real vs. mocked

| Component | Real or double | Why |
|---|---|---|
| Express HTTP app | Real (in-process via Supertest) | Request parsing, status codes and raw-body signature checks are where bugs hide. No port needed. |
| Lifecycle / billing rules | Real | This is the thing under test. |
| SQLite (`node:sqlite`, in-memory) | Real | Constraints and transactions actually run. A fresh DB per test gives isolation for free. |
| Payment provider | **Fake** (`FakePaymentProvider`) | External dependency. Scriptable outcomes + call recording. |
| Webhook delivery | **Simulated** (`WebhookSimulator`) | Tests build and sign the payloads themselves, including forged ones. |
| Clock | **Manual clock** | Trial end and billing dates need to be controlled, not waited for. |
| Scheduler | Replaced by a direct `runBilling()` call | Keeps time out of the tests. |

The webhook simulator computes the HMAC with Node's `crypto` directly and does **not**
reuse the service's signing helper. If the service's signature code were wrong, reusing
it in the test would hide the bug.

## 4. Design patterns used

| Pattern | Where | Problem it solves |
|---|---|---|
| Explicit transition table (state machine) | `src/domain/lifecycle.ts` | All legal moves are in one table. `SubscriptionRepository.transition()` is the **only** code that writes `status`, and it goes through the table. An illegal move throws instead of silently writing. |
| Strategy | `src/domain/plans.ts` (`TrialFirstPlan`, `ChargeUpfrontPlan`) | basic and pro onboard differently (trial vs. charge now). The service asks the plan what to do instead of `if (plan === 'pro')`. |
| Interface seam / DI | `src/provider/PaymentProvider.ts`, injected in `src/app/compose.ts` | Tests inject `FakePaymentProvider`. The service never knows which one it has. |
| Repository | `src/persistence/repositories.ts` | Tests and service read DB state through the same typed methods – no SQL inside test files. |
| Builder | `tests/support/builders/*` | Requests, customers and webhook events are written as intent (`aPaymentFailedEvent().forInvoice(inv)`), and only the field under test is overridden. |
| Factory / fixture object | `tests/support/TestEnvironment.ts` | One call wires DB + clock + fake provider + app + API client + simulator + verifier, so every test starts isolated and identical. |

## 5. API contracts

```
POST /subscriptions           201 { id, customer_id, plan, status, trial_ends_at, next_billing_at, canceled_at, created_at }
                              400 VALIDATION_ERROR | UNKNOWN_PLAN
                              422 UNKNOWN_CUSTOMER | INVALID_PAYMENT_METHOD
                              402 PAYMENT_DECLINED      (basic plan, upfront charge)
                              504 PROVIDER_TIMEOUT      (basic plan, upfront charge)
GET  /subscriptions/:id       200 subscription | 404 NOT_FOUND
POST /subscriptions/:id/cancel 200 subscription | 404 NOT_FOUND | 409 INVALID_TRANSITION
POST /webhooks/payment-provider
                              200 { result: applied | ignored | duplicate, reason? }
                              401 INVALID_SIGNATURE
                              400 MALFORMED_PAYLOAD | VALIDATION_ERROR
```

Error body is always `{ error: { code, message, details? } }`.

## 6. Database entities and invariants

Entities checked: `subscriptions`, `invoices`, `webhook_events`, `audit_log`
(plus seeded `customers` / `payment_methods`).

Invariants (checked by `BillingVerifier.holdsInvariants()`, called after each step in
the lifecycle tests – not just at the end):

1. API `GET` and the DB row agree on status and plan.
2. `active` ⇒ at least one paid invoice exists.
3. `canceled` ⇔ `canceled_at` is set.
4. Audit log is a continuous chain: first entry `from = null`, each `from` equals the
   previous `to`, last `to` equals current status.
5. At most one `pending` invoice per subscription (no double charge while waiting on a timeout).
6. Every invoice amount/currency equals the plan price.
7. Paid invoices have a `provider_charge_id`, and no charge id appears twice.
8. Timestamps are coherent (`updated_at ≥ created_at`, invoices not older than their subscription).

Extra assertions in specific tests:
- duplicate webhook ⇒ one `webhook_events` row with `delivery_count = 2`, invoice count
  and audit count unchanged, provider not called.
- rejected requests ⇒ zero subscription rows and zero provider calls.

### Seeding, cleanup, stale data
- Every test builds a new `TestEnvironment` → brand-new in-memory database.
  Nothing to clean, nothing shared between tests.
- Customers are seeded through `CustomerBuilder`. Subscriptions are **never** inserted
  directly – they are moved into state via the public API and billing runs
  (`env.given.*`). That way setup can't create a state the real code couldn't reach.
- Assertions always look up by the id returned in *this* test, so there is no chance of
  matching a leftover row.

## 7. Webhook / idempotency strategy

- `event_id` is the primary key of `webhook_events`. On redelivery the processor finds
  the row, bumps `delivery_count`, and returns `duplicate` without touching anything else.
- The whole webhook is processed inside one DB transaction.
- Out-of-order protection is at the **invoice** level: once an invoice is `paid` or
  `failed` it's settled, and any later success/failure event for it is ignored as
  `invoice_already_settled`. So `failed` arriving after `succeeded` can't regress the
  subscription.
- A canceled subscription ignores every payment event.

## 8. Test levels / suite layout

| Spec | Level |
|---|---|
| `unit/lifecycle-table.spec.ts` | Pure unit – every (state, trigger) pair |
| `api-contract.spec.ts` | API + webhook HTTP handling |
| `lifecycle.spec.ts` | State machine through the real app |
| `webhooks.spec.ts` | Idempotency, out-of-order, ignored events |
| `payment-provider.spec.ts` | Mock interaction: count, args, outcomes |
| `persistence.spec.ts` | Invariants at every stage + retries exhausted |
| `e2e.spec.ts` | One longer journey across all layers |
| `schema.spec.ts` | Schema sanity (`npm run validate-schema`) |

## 9. Known limitations

- No concurrency tests. SQLite + a single Node process serialises everything, so a
  parallel test here wouldn't prove much. I'd add it against Postgres with real
  parallel requests.
- `payment.refunded` is implemented (invoice → refunded) but only lightly tested,
  and refunds don't change subscription state.
- If the upfront `basic` charge times out we return 504 and persist nothing, but the
  provider may actually have charged the card. A real system needs a reconciliation
  job for this.
- If a subscription is canceled while an invoice is still pending, that invoice stays
  pending forever.
- The service and the tests share the repository classes. That keeps tests short but
  means a mapping bug in a repository could hide from both sides. The schema spec and
  a couple of raw-count checks partly cover this.
- No linting configured.
