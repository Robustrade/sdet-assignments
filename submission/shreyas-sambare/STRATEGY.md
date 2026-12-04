
# Subscription and Billing Service – Test Strategy

## 1. My Understanding of the Problem

My understanding is that this assignment is not limited to validating a few subscription APIs. The main objective is to verify whether the complete subscription lifecycle works correctly, including payment processing, state changes, webhook events, and database updates.

I will approach this by covering both individual API scenarios and end-to-end business flows. I also want to ensure that the system behaves correctly when something goes wrong, such as a declined payment, duplicate webhook, or an invalid state transition.

## 2. Tools and Technical Choices

I plan to use the following technologies:

- **TypeScript:** To maintain type safety and write structured, reusable code.
- **Vitest:** To execute test cases and manage assertions.
- **Supertest:** To send API requests and validate responses.
- **Node.js and Express:** To implement a lightweight service if the assignment does not provide an existing application.
- **SQLite:** To validate data persistence without requiring an external database.
- **Node.js Crypto:** To generate and verify webhook signatures.

I have selected these tools because they support API-level testing and can be integrated into a lightweight test setup.

## 3. Areas I Plan to Validate

### A. Subscription APIs

I will start with the basic subscription operations:

- Create a subscription with valid customer and plan details.
- Retrieve an existing subscription and verify its details.
- Cancel a subscription through the API.
- Check how the application responds to invalid or incomplete requests.

### B. Subscription Lifecycle

I consider lifecycle validation one of the most important parts of this assignment.

I will verify how a subscription moves between `trialing`, `active`, `past_due`, and `canceled` states.

My scenarios will include:

- Successful payment moving a subscription to active.
- Failed payment moving a subscription to past_due.
- Successful retry recovering a past_due subscription.
- Exhausted retries resulting in cancellation.
- API cancellation from supported states.
- Attempts to perform unsupported state transitions.

I will also verify that a canceled subscription cannot become active again because of a later event.

### C. Payment Processing

Since the actual payment gateway should not be a dependency for automation, I will introduce a mock payment provider.

I plan to cover:

- Successful payment response.
- Payment decline.
- Provider timeout or failure.
- Verification of the payment request parameters.
- Verification that the provider is called the expected number of times.

This will help validate application behavior without making real payment requests.

### D. Webhook Handling

Webhook reliability is another important area because the same event may be delivered more than once or may arrive in an unexpected order.

I will cover:

- Valid and invalid webhook signatures.
- Duplicate webhook events.
- Payment success and failure events.
- Out-of-order events.
- Events received after subscription cancellation.

I will specifically check that processing the same event multiple times does not create duplicate payment or invoice records.

### E. Database Validation

I will not depend only on API response status codes to decide whether a scenario has passed.

Where applicable, I will verify the underlying persisted data, including:

- Subscription status and associated customer details.
- Invoice and payment records.
- Processed webhook event records.
- Consistency between API responses and database records.

## 4. Design and Code Structure

I want to keep the solution modular rather than putting all test logic into a single test file.

I plan to use these design patterns:

- **State Pattern:** To keep subscription state transition rules in one place.
- **Builder Pattern:** To prepare subscription and customer test data without repeating object creation logic.
- **Strategy/Adapter Pattern:** To keep payment provider behavior replaceable and easy to mock.
- **Repository Pattern:** To separate database operations from service and test logic.

The intention is to make the code easier to maintain and extend when new scenarios are introduced.

## 5. Proposed Framework Structure

The framework will be organized into separate areas for:

- API communication and request handling.
- Subscription and billing business logic.
- Database access and repositories.
- Reusable test data builders.
- Test setup and cleanup.
- Mock payment provider.
- API, lifecycle, webhook, and integration tests.

This separation should make it easier to identify failures and understand which layer is responsible for a particular behavior.

## 6. Assumptions

- If the repository does not contain an existing subscription service, I will implement a minimal service to exercise the required scenarios.
- Payment provider interactions will be simulated using mocks.
- SQLite will be used for local and repeatable database validation.
- The implementation will prioritize the business rules and scenarios defined in the assignment rather than attempting to build a complete commercial billing platform.

## 7. Completion Criteria

I will consider the solution complete when the required subscription operations and lifecycle transitions are covered, invalid transitions are handled correctly, webhook processing is idempotent, and payment and database behavior can be verified through automated tests.

The final implementation should also be easy to execute locally and should clearly communicate test results and failures.
