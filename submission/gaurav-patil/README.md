\# Subscription \& Billing Test Suite



Option 2: minimal Express fixture + in-memory store, tested with Vitest and Supertest.



\## Run

cd submission/gaurav-patil

npm install

npm test

npm run typecheck



\## Notes

\- basic starts in trialing (7-day trial, no charge on create).

\- pro charges 4900 USD on create and starts active.

\- Store resets per test (new Store + FakePaymentProvider instance).

\- payment.refunded updates the invoice and audit log without flipping status.

