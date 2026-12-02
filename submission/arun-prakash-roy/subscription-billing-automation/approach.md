# Test Approach

## Objective and scope

The upstream assignment asks for a maintainable automated validation solution
for a stateful subscription and billing workflow. It emphasizes API behavior,
lifecycle rules, persistence, mocked provider interactions, and webhook
reliability. No running service or formal API contract was supplied, so this
submission builds a minimal service fixture to make those behaviors testable.

The fixture is deliberately narrow. It demonstrates integration test design
and billing-related persistence invariants; it is not a production billing
system.

## Test levels

- **API:** Supertest exercises Express routes and checks response status and
  payloads, including invalid requests.
- **Lifecycle:** tests cover allowed status transitions, rejected transitions,
  and webhook-driven updates.
- **Persistence:** repositories verify subscription, invoice, webhook delivery,
  and audit records alongside the API result.
- **Provider boundary:** an injected mock records calls and supplies success,
  decline, and timeout outcomes. No real payment provider is contacted.
- **End-to-end:** scenarios connect HTTP requests or webhook delivery to the
  resulting provider interaction and stored state.

Each test receives a fresh in-memory SQLite database, app, customer, and mock
provider. This isolates state between scenarios.

## API behavior

| Operation                             | Behavior                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `POST /subscriptions`                 | Creates a subscription. `basic` starts trialing; `pro` is charged immediately. |
| `GET /subscriptions/:id`              | Returns the persisted subscription or 404.                                     |
| `POST /subscriptions/:id/cancel`      | Cancels a non-canceled subscription; rejects repeated cancellation.            |
| `POST /subscriptions/:id/change-plan` | Immediately changes the plan without billing side effects.                     |
| `POST /webhooks/payment-provider`     | Validates a signed payment event and processes it idempotently.                |

Plan-change requests accept `{ "plan": "basic" }` or `{ "plan": "pro" }`.
Success returns HTTP 200 and the updated subscription. Unknown subscriptions
return 404; missing or invalid plans return 400; canceled subscriptions and
requests for the current plan return 409.

## Plan and billing assumptions

- `basic` costs USD 19.00 and includes a 14-day trial.
- `pro` costs USD 49.00 and has no trial; creation triggers an immediate charge.
- Amounts are stored in minor currency units.
- A plan change updates the plan and update timestamp immediately. It preserves
  the current `trialEndsAt`, creates no invoice, calls no provider, and does not
  modify existing invoices or their amounts.
- The fixture does not implement proration, immediate upgrade charges, or
  scheduled downgrades.
- If retry reuses an existing pending invoice, it charges that invoice's stored
  amount and currency, regardless of a subsequent plan change. If no pending
  invoice exists and retry creates one, that new invoice uses the current plan's
  configured price.

These plan-change rules were added as explicit fixture behavior because the
assignment mentions plan changes but does not define their billing semantics.

## Persistence and invariants

SQLite stores customers, subscriptions, invoices, webhook events, duplicate
delivery attempts, and audit events. Tests use repository methods to inspect
persisted state. Important invariants include:

- API-visible subscription state matches the stored subscription.
- A canceled subscription cannot be reactivated by later payment events.
- A subscription becomes active only after a successful persisted payment.
- Duplicate webhook event IDs do not repeat processing side effects.
- A failed event after a paid invoice does not regress the subscription.
- Retrying a pending invoice reuses its ID/idempotency key and stored amount.
- A plan change leaves trial dates and existing invoice records unchanged.
- A plan change does not create an invoice or call the payment provider.

Webhook event identity and processing are serialized in an immediate SQLite
transaction. The provider charge occurs outside local database transactions;
the fixture uses idempotency keys and retains uncertain attempts as pending.

## Design choices

- **State transition table:** `SubscriptionState` centralizes allowed lifecycle
  transitions and rejects invalid ones.
- **Repository pattern:** repositories encapsulate SQLite reads and writes so
  tests can verify persisted outcomes without embedding SQL in scenarios.
- **Builder pattern:** builders provide readable customer, subscription, and
  webhook data setup.
- **Dependency injection / provider seam:** the service accepts a
  `PaymentProvider`, allowing deterministic mock outcomes and call assertions.
- **Test context factory:** one fixture builds an isolated app, database,
  repositories, API clients, and provider for each test.

## Known limitations

- There is no recurring billing scheduler, trial-expiration worker, or retry
  schedule.
- Plan changes do not model billing-cycle dates, proration, charges for upgrades,
  or deferred downgrades.
- Retry exhaustion is a service operation and has no HTTP endpoint.
- Refund processing moves an active subscription to `past_due` as a fixture
  policy; this is not a universal billing rule.
- Provider timeouts and thrown errors are treated as uncertain outcomes. The
  fixture does not reconcile with an external provider or model multiple
  production service instances.
- The webhook validator checks signatures and basic payload shape, but does not
  model provider-specific schemas, timestamps, or sequence numbers.
- The test webhook secret is non-production and must not be used with real
  payment credentials.
