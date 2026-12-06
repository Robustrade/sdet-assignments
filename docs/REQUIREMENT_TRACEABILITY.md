# Requirement-to-Test Traceability

| Assignment requirement | Evidence in this solution |
|---|---|
| Create subscription with initial plan state | `tests/subscription-api.test.ts` — creates trial subscription and compares API/repository |
| Retrieve subscription | `tests/subscription-api.test.ts` — retrieve created resource |
| Cancel trialing subscription | `tests/subscription-api.test.ts` — cancellation and audit record |
| Reject unknown customer, plan and invalid payment method | `tests/subscription-api.test.ts` — parameterized validation cases; asserts no persistence/provider call |
| All valid lifecycle transitions | `tests/provider-and-state.test.ts` — transition-table cases |
| At least two invalid transitions | `tests/provider-and-state.test.ts` — canceled→active, canceled→past_due and others |
| Success webhook activates subscription | `tests/webhook-lifecycle.test.ts` — paid invoice + audit |
| Failure webhook moves subscription to past_due | `tests/webhook-lifecycle.test.ts` — failed invoice |
| Duplicate webhook idempotency | `tests/webhook-lifecycle.test.ts` — one invoice/event/audit side effect |
| Canceled subscription cannot reactivate | `tests/webhook-lifecycle.test.ts` — stray success event remains canceled |
| Late failure after success does not regress | `tests/webhook-lifecycle.test.ts` — same invoice remains paid and subscription active |
| Invalid signature and malformed payload | `tests/webhook-lifecycle.test.ts` — 401/400 and no event persistence |
| Refund event persistence | `tests/webhook-lifecycle.test.ts` — paid invoice becomes refunded |
| Provider call arguments and count | `tests/provider-and-state.test.ts` — immediate charge checks full payload and one call |
| Provider decline and timeout | `tests/provider-and-state.test.ts` — remains past_due and failed invoice persisted |
| Database and audit checks | Repository assertions throughout API and webhook tests |
| Builder, provider seam and repository pattern | `src/domain/builders.ts`, `src/infrastructure/payment-provider.ts`, `src/infrastructure/repository.ts` |

## Deliberate scope notes

The service has no retry scheduler, so retry-exhausted cancellation is validated at the state-machine layer rather than through a timed background job. Concurrency/racing webhook delivery is bonus scope and is not claimed as covered. The implementation uses an in-memory repository; SQL integration is not claimed.
