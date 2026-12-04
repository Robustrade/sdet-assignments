# Subscription & Billing Service — Detailed Test Scenarios

Status: planned, not executed. Companion to APPROACH.md. Source: [assignment](https://github.com/Robustrade/sdet-assignments/blob/main/SDET_ASSIGNMENT.md).

## Test setup and conventions

Use a fresh in-memory SQLite database, seeded customer cust_001 and payment method pm_test_visa_4242, injected clock and configurable payment fake per test. Use real HTTP requests through Supertest and independent SQL-backed assertions. Advance the clock and invoke a fixture billing trigger to start due attempts; no sleeps. Close database after each test. Prices in cents: basic 1900 / 7 days, pro 4900 / 14 days; USD. Three confirmed declines exhaust retries. Zero-trial configuration is a separate fixture variant. These and HTTP codes below are proposed contracts from APPROACH.md, not externally confirmed rules.

Provider fake returns success, decline or timeout. Each genuine attempt has a stable reference; confirmed retries use new attempt references for the same invoice. An ambiguous timeout is reconciled or replayed with the same reference, not treated as a confirmed decline. Signed events use HMAC-SHA256 over raw JSON bytes. Each event has an event ID, subscription ID, invoice ID, amount and currency. Separate delivery audit rows from unique processed-event records. Refunds are recorded against a paid invoice without changing entitlement in this fixture.

For every successful mutation, independently GET the subscription and compare with stored state; assert exact scoped row counts, amounts, references and timestamps. For rejected/ignored requests, compare business snapshots before and after, allowing only explicitly expected audit changes. Provider counts below are incremental unless specified. P0 = essential; P1 = additional; P2 = bonus. All cases remain planned.

## API and plan contracts

| ID | Priority | Setup and action | Expected API / workflow | Persistence and provider assertions |
|---|---|---|---|---|
| API-01 | P0 | Create basic and pro separately (parameterized) | 201; correct ID, customer, plan, trialing; GET 200 matches | One subscription each; exact trial end +7/+14 days; no invoice/payment or provider call before trial ends |
| API-02 | P0 | Create using zero-trial config; provider succeeds | 201; active after confirmed success | One paid invoice and successful payment; one call with correct amount, USD, customer, method and reference |
| API-03 | P0 | Create with unknown plan, missing fields, wrong types, unknown customer or invalid payment method (parameterized) | 400; structured error | No new subscription, invoice or payment; zero calls |
| API-04 | P0 | GET unknown ID | 404 | No mutations or calls |
| API-05 | P0 | Cancel already canceled subscription | 409; remains canceled | Original cancellation timestamp unchanged; zero calls |
| API-06 | P1 | Cancel unknown ID | 404 (proposed) | No mutations or calls |
| PLAN-01 | P0 | Advance clock to just before and then exactly at trial end for both plans; trigger billing | No early charge; correct due charge | Before: zero calls; at due: one call, correct price and period; no duplicate invoice |
| PLAN-02 | P1 | Schedule basic-to-pro change, then advance to next cycle | PATCH 200; current plan unchanged until next cycle; then pro | Pending plan recorded; next invoice 4900; no immediate charge; no proration |
| PLAN-03 | P1 | Change to invalid plan or change canceled subscription | 400 or 409 respectively | No plan or billing changes; zero calls |

## Lifecycle coverage

For success/decline cases, exercise provider outcome and corresponding signed event where appropriate. The fixture must correlate them to one attempt, not count both as separate charges. A valid webhook returns 200. Billing trigger itself is a fixture operation, not a public API contract.

| ID | Priority | Setup and action | Expected transition | Persistence and provider assertions |
|---|---|---|---|---|
| LIFE-01 | P0 | Trialing; advance to trial end; first charge succeeds | trialing → active | Paid invoice, successful attempt, one charge; exact plan amount |
| LIFE-02 | P0 | Trialing; first charge declined | trialing → past_due | Failed attempt and unpaid/failed invoice; no success record; one charge |
| LIFE-03 | P0 | Active with paid first invoice; next cycle declines | active → past_due | New failed renewal invoice; original paid invoice unchanged; one charge |
| LIFE-04 | P0 | Past_due after decline; retry succeeds | past_due → active | Same invoice now paid; failed attempt retained; one new successful attempt and one new provider call |
| LIFE-05 | P0 | Past_due after first decline; two further confirmed declines | past_due → canceled on third decline | Three failed attempts total for invoice; cancellation timestamp; no fourth charge even when clock advances |
| LIFE-06 | P0 | Active; cancel via API; advance beyond next due date | active → canceled; 200 | Prior paid invoice retained; cancellation timestamp; no future charge |
| LIFE-07 | P0 | Trialing; cancel via API; advance beyond trial end | trialing → canceled; 200 | No billing records or provider calls; cancellation timestamp |
| LIFE-08 | P0 | Canceled with a known pending/failed invoice; send late success | canceled → canceled; 200 ignored | No reactivation or new charge; record ignored delivery; any external settlement reconciliation is outside fixture scope |
| LIFE-09 | P0 | Canceled with known invoice; send late failure | canceled → canceled; 200 ignored | No state regression, retry or charge; audit ignored event |
| LIFE-10 | P0 | Parameterize all disallowed distinct-state pairs against independent expected transition table | Rejected by state machine | No state mutation; unit-level complement to HTTP tests |

## Webhook and financial integrity

| ID | Priority | Setup and action | Expected API / workflow | Persistence and provider assertions |
|---|---|---|---|---|
| WH-01 | P0 | Pending known invoice; send correctly signed success | 200; active | One paid invoice/successful attempt; one processed event; zero additional charge |
| WH-02 | P0 | Send valid payload with missing, incorrect or tampered signature | 401 | No processed event or financial/state mutation; zero calls |
| WH-03 | P0 | Sign malformed JSON or payload with missing fields, invalid types or unsupported event type | 400 | No business mutation or processed event; zero calls |
| WH-04 | P0 | Send identical successful event twice | Both 200; second no-op | One unique processed event, two delivery audit entries (processed/duplicate), one payment/invoice, no extra charge |
| WH-05 | P0 | Send success then delayed failure for same invoice with different event ID | Both 200; remains active | Paid invoice remains paid; stale failure audited; no new failed attempt or charge |
| WH-06 | P0 | Send signed event with unknown subscription/invoice, mismatched ownership, amount or currency | 400 (proposed) | No business mutation; rejected delivery audited if parseable; zero calls |
| WH-07 | P0 | Send refund for a known successful payment | 200; active unchanged under assumed policy | Refund record linked to original payment; original success retained; no charge |
| WH-08 | P1 | Replay same refund event | 200; no-op | One refund; duplicate delivery audited; no charge |
| WH-09 | P1 | Two different event IDs for same settled invoice/payment | 200; second financial effect ignored | One successful payment; both event IDs tracked; no additional charge |
| WH-10 | P2 | Deliver same signed event concurrently | Both accepted or safely retriable | One financial effect; no duplicate charge; unique event constraint holds |

## Provider and recovery

| ID | Priority | Setup and action | Expected workflow | Persistence and provider assertions |
|---|---|---|---|---|
| PAY-01 | P0 | Trigger due billing with success/decline (parameterized) | Correct active/past_due result | Exactly one call per attempt; assert amount, currency, customer, method, invoice and stable reference; outcome persisted |
| PAY-02 | P0 | Provider times out during due charge | No unconfirmed activation; existing state retained until reconciliation (proposed) | Pending/unknown attempt recorded; no success record or confirmed-decline increment; one call |
| PAY-03 | P0 | Reconcile timeout via signed success for same attempt | Active after confirmation | Same invoice and attempt updated; one successful payment; no additional provider charge |
| PAY-04 | P0 | Retrieve, reject creation, cancel or replay webhook | Appropriate API response | Zero additional provider calls for each action |
| REC-01 | P0 | Provider succeeds; inject failure during atomic webhook business update before commit; replay event after recovery | First delivery 500; replay 200; active only after commit | First: no partial success/state or processed marker; second: one successful payment and processed event; provider charged once total |
| REC-02 | P1 | Simulate timeout then retry transport with original idempotency reference | Reconcile one logical charge | Same reference on both transport calls; fake deduplicates financial charge; one payment; distinguish transport calls from actual charges |

## End-to-end and cross-layer checks

| ID | Priority | Flow | Expected result |
|---|---|---|---|
| E2E-01 | P0 | Create pro → GET → trial expiry success → renewal decline → successful retry → cancel → late success → advance clock | trialing → active → past_due → active → canceled → canceled; compare API and SQL after each step; two invoices, three billing attempts (success, decline, success), two successful payments, three provider calls total; no post-cancel charge |
| DB-01 | P0 | Apply common invariant assertions to every lifecycle case | Active has a successful persisted payment; canceled terminal; API/SQL agree; valid references and timestamps; no duplicate successful payment per invoice; correct plan amount and currency |

## Requirement traceability

| Assignment area | Scenario IDs |
|---|---|
| Creation and validation | API-01–06, PLAN-01 |
| All seven lifecycle transitions | LIFE-01–07 |
| Invalid transitions | LIFE-08–10 |
| Webhook authentication and payload | WH-01–03, WH-06 |
| Duplicate and out-of-order delivery | WH-04–05, WH-08–10 |
| Refund | WH-07–08 |
| Provider success, decline, timeout and arguments | PAY-01–04, LIFE-01–05 |
| Persistence, audit and recovery | DB-01, REC-01–02, WH-04–09 |
| End-to-end | E2E-01 |
| Plan changes | PLAN-02–03 (additional scope; document if omitted) |

## Implementation order and exit criteria

Start with API-01, LIFE-01, WH-04 and REC-01 as behavior-first tests. Build minimal support in Red/Blue/Green increments; then complete all P0 cases before P1/P2. Reuse assertions and parameterization instead of duplicating tests. Report actual executed/passed/failed/skipped cases and any deviations from this plan in README. No claim of passing tests is made here. Fixture tests do not prove production payment compatibility, distributed exactly-once processing or restart durability. AI assisted scenario drafting; candidate review and execution are pending.
