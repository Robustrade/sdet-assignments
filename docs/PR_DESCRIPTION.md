PR: Add subscription billing automation fixture and SDET validation suite
Summary
Adds a small TypeScript subscription/billing fixture and an object-oriented Vitest/Supertest suite. The fixture provides deterministic API and webhook behavior so the assignment's lifecycle, idempotency, persistence and provider interaction requirements can be executed locally.
Test strategy
Coverage includes API contract and validation, lifecycle transition rules, webhook processing, repository persistence, mock provider interaction and end-to-end request-to-persistence flows. The scope intentionally excludes frontend, real payment integration, retry scheduling, proration, taxes and performance testing.
OOP and design patterns
State transition table: centralizes lifecycle rules and rejects illegal transitions.
Builders: create customer, subscription request and webhook data in scenario-focused form.
Payment provider adapter/interface: injects a configurable test double and keeps network/payment details out of domain logic.
Repository: provides one persistence seam for fixture behavior and assertions.
API and webhook validation
Typed fixture endpoints cover subscription creation, retrieval, cancellation and payment webhooks. Webhook requests are signed with HMAC-SHA256 over the raw JSON body. Tests cover invalid signatures, malformed payloads, duplicate event IDs, late failure after success, and events received after cancellation.
Database validation
The in-memory repository tracks subscriptions, invoices, webhook event IDs and audit entries. Assertions compare API-visible status with persisted state and verify absence of duplicate/invalid side effects. Each test resets and reseeds the repository.
Mock provider
The `PaymentProvider` interface is implemented by `MockPaymentProvider`, which captures each request and can return success, decline or timeout. Tests verify amount, currency, customer, payment method and idempotency key, as well as the number of calls.
Architecture and maintainability
The code is separated into domain, application, infrastructure, HTTP, testkit and test layers. Tests describe business behavior and inspect persistence through the repository rather than embedding storage details in assertions.
Responsible AI usage
AI assistance was used to accelerate scaffolding and documentation. Before submitting, the author should personally run the commands, review the state and persistence behavior, verify the test assertions, and be ready to explain design choices and limitations. Do not claim manual verification that has not been performed.
Known limitations
This is a minimal fixture, not a production billing service. The repository is in-memory, and concurrent event delivery, transactional persistence, durable uniqueness constraints, retry scheduling and real provider integration are not modeled.
