## Summary
Tests for a Subscription & Billing Service: a small Express + in-memory SQLite fixture with a mocked payment provider. [STRATEGY.md](STRATEGY.md) is the spec. **113 tests pass; 7 invariants are checked after every test.**

## Test Strategy
Unit tests (state machine, plans, HMAC) plus API tests through Supertest. Real: app, SQLite, HMAC. Mocked: payment provider and clock.

## Design Patterns
- **State:** a transition table that rejects illegal moves (`subscriptionStateMachine.ts`).
- **Strategy/DI:** the `PaymentProvider` interface, so tests swap in a mock.
- **Builder:** test data with valid defaults.
- **Repository:** status changes only through `applyTransition`, with an audit row in one transaction.

## API Validation
`400` for bad input, `422` for rule failures. Every rejection also proves zero rows written and zero provider calls.

## Database Validation
A separate read-only `DbInspector` checks rows. `assertInvariants()` runs after every test, and a dedicated spec proves each invariant fires.

## Mock Provider & Webhooks
- Provider: scripted succeed, decline or timeout; exact arguments and call counts asserted.
- Idempotency: a duplicate `event_id` (repeated or parallel) applies once.
- Out of order: older events are `stale` and change nothing.

## Lifecycle Coverage
All 10 transitions are unit-tested and 9 run through the API (`active → past_due` needs renewals, which are out of scope). Invalid: `canceled → active`, `canceled → canceled`.

## Validation
`npm ci && npm run lint && npm run typecheck && npm test`, also run from a clean setup.

## Known Limitations
Single-process concurrency only; webhook amount isn't checked against the invoice; better-sqlite3 and TypeScript are pinned (see README).

## Responsible AI Usage
I used Claude for planning and Claude Code in VS Code for implementation. I set the assumptions, reviewed every step's diff and tests, asked for simpler code, and checked the clean-install run.

## Author Checklist
- [x] Linting passes
- [x] Type check passes
- [x] Test suite passes
- [x] Schema/setup validation passes
- [x] Every lifecycle transition is exercised
- [x] At least two invalid transitions are proven impossible
- [x] Webhook idempotency is tested
- [x] README was tested from a clean setup
